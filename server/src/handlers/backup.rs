use super::common::workspace_id;
use crate::app::AppState;
use crate::auth::CurrentUser;
use crate::trpc::{ProcedureContext, ProcedureFuture, ProcedureHandler};
use anyhow::{anyhow, bail, Context};
use axum::extract::{DefaultBodyLimit, Multipart, State};
use axum::http::StatusCode;
use axum::routing::post;
use axum::{Json, Router};
use futures::FutureExt;
use serde_json::{json, Map, Value};
use sqlx::Row;
use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::{Cursor, Read, Write};
use std::path::{Path, PathBuf};
use uuid::Uuid;
use zip::write::SimpleFileOptions;

const MAX_BACKUP_REQUEST_BYTES: usize = 256 * 1024 * 1024;

pub fn router() -> Router<AppState> {
    Router::new().route(
        "/import",
        post(import_backup).layer(DefaultBodyLimit::max(MAX_BACKUP_REQUEST_BYTES)),
    )
}

pub fn register(registry: &mut HashMap<&'static str, ProcedureHandler>) {
    registry.insert("task.exportMarkdown", export_markdown);
}

struct MarkdownExportFile {
    path: String,
    content: String,
}

struct StagedImportFile {
    staged_path: PathBuf,
    final_path: PathBuf,
    activated: bool,
}

struct ImportFileStaging {
    root: PathBuf,
    files_root: PathBuf,
    files: Vec<StagedImportFile>,
    committed: bool,
}

impl ImportFileStaging {
    fn new(data_dir: &str) -> anyhow::Result<Self> {
        let files_root = Path::new(data_dir).join("files");
        let root = files_root
            .join(".imports")
            .join(Uuid::new_v4().simple().to_string());
        fs::create_dir_all(&root)?;
        set_private_directory(&files_root)?;
        set_private_directory(&root)?;
        Ok(Self {
            root,
            files_root,
            files: Vec::new(),
            committed: false,
        })
    }

    fn stage(&mut self, content: &[u8], original_name: &str) -> anyhow::Result<String> {
        let safe_name = sanitize_file_name(original_name);
        let extension = Path::new(&safe_name)
            .extension()
            .and_then(|value| value.to_str())
            .map(|value| format!(".{value}"))
            .unwrap_or_default();
        let file_name = format!(
            "{}_{}{}",
            chrono::Utc::now().timestamp_millis(),
            Uuid::new_v4().simple(),
            extension
        );
        let staged_path = self.root.join(&file_name);
        let final_path = self.files_root.join(&file_name);
        if final_path.exists() {
            bail!("generated attachment target already exists");
        }
        fs::write(&staged_path, content)?;
        set_private_file(&staged_path)?;
        self.files.push(StagedImportFile {
            staged_path,
            final_path,
            activated: false,
        });
        Ok(format!("/api/file/{file_name}"))
    }

    fn activate(&mut self) -> anyhow::Result<()> {
        for file in &mut self.files {
            fs::rename(&file.staged_path, &file.final_path)?;
            file.activated = true;
        }
        Ok(())
    }

    fn finish(mut self) {
        self.committed = true;
        if let Err(error) = fs::remove_dir_all(&self.root) {
            tracing::warn!(%error, path = %self.root.display(), "could not remove completed import staging directory");
        }
    }
}

impl Drop for ImportFileStaging {
    fn drop(&mut self) {
        if !self.committed {
            for file in self.files.iter().filter(|file| file.activated) {
                let _ = fs::remove_file(&file.final_path);
            }
        }
        let _ = fs::remove_dir_all(&self.root);
    }
}

async fn import_backup(
    user: CurrentUser,
    State(state): State<AppState>,
    mut multipart: Multipart,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    let mut mode = "workspace".to_string();
    let mut archive_bytes = Vec::new();

    while let Some(field) = multipart.next_field().await.map_err(bad_request)? {
        let Some(name) = field.name().map(ToString::to_string) else {
            continue;
        };
        if name == "mode" {
            mode = field
                .text()
                .await
                .unwrap_or_else(|_| "workspace".to_string());
        } else if name == "file" {
            archive_bytes = field.bytes().await.map_err(bad_request)?.to_vec();
        }
    }

    if archive_bytes.is_empty() {
        return Err((
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "backup file is required" })),
        ));
    }
    if mode != "workspace" && mode != "full" {
        return Err((
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "unsupported import mode" })),
        ));
    }

    let manifest = read_manifest_from_zip(&archive_bytes).map_err(|err| {
        (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": err.to_string() })),
        )
    })?;
    if manifest.get("schema").and_then(Value::as_str) != Some("blinkora.backup.v1") {
        return Err((
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "unsupported backup schema" })),
        ));
    }

    let workspaces = manifest
        .get("workspaces")
        .and_then(Value::as_array)
        .ok_or_else(|| {
            (
                StatusCode::BAD_REQUEST,
                Json(json!({ "error": "invalid backup manifest" })),
            )
        })?;
    let selected_workspaces: Vec<&Value> = if mode == "workspace" {
        workspaces.iter().take(1).collect()
    } else {
        workspaces.iter().collect()
    };

    // A backup is only safe to import when every restorable attachment is
    // physically present in the archive. Falling back to the source path here
    // would make the imported workspace share ownership of the original S3
    // object; deleting the import could then delete the source object's bytes.
    validate_import_attachment_files(&archive_bytes, &selected_workspaces).map_err(|_| {
        (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "backup attachment file is missing" })),
        )
    })?;

    let _write_guard = state.write_guard().await;
    let mut file_staging =
        ImportFileStaging::new(&state.config.data_dir).map_err(internal_error)?;
    let mut attachment_path_maps = Vec::with_capacity(selected_workspaces.len());
    let mut restored_attachment_files = 0usize;
    for item in &selected_workspaces {
        let mut attachment_path_map = HashMap::new();
        for attachment in item
            .get("attachments")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            if !is_restorable_attachment(attachment) {
                continue;
            }
            let old_path = attachment.get("path").and_then(Value::as_str).unwrap_or("");
            let file_ref = attachment
                .get("fileRef")
                .and_then(Value::as_str)
                .expect("attachment archive was preflighted");
            let content = read_zip_file(&archive_bytes, file_ref).map_err(|_| {
                (
                    StatusCode::BAD_REQUEST,
                    Json(json!({ "error": "backup attachment file is missing" })),
                )
            })?;
            let original_name = attachment
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or("attachment");
            let new_path = file_staging
                .stage(&content, original_name)
                .map_err(internal_error)?;
            attachment_path_map.insert(old_path.to_string(), new_path);
            restored_attachment_files += 1;
        }
        attachment_path_maps.push(attachment_path_map);
    }

    let mut tx = state.pool().begin().await.map_err(internal_error)?;
    let mut imported_workspace_ids = Vec::new();
    let mut imported_note_count = 0usize;
    let mut imported_attachment_count = 0usize;
    let missing_attachment_files = 0usize;

    for (item, attachment_path_map) in selected_workspaces
        .into_iter()
        .zip(attachment_path_maps.iter())
    {
        let workspace = item.get("workspace").unwrap_or(item);
        let source_name = workspace
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or("Imported Workspace");
        let imported_name = format!(
            "Imported - {} - {}",
            source_name,
            chrono::Utc::now().format("%Y%m%d%H%M%S")
        );
        let description = workspace
            .get("description")
            .and_then(Value::as_str)
            .unwrap_or("");
        let icon = workspace.get("icon").and_then(Value::as_str).unwrap_or("");
        let color = workspace.get("color").and_then(Value::as_str).unwrap_or("");
        let new_workspace_id: i32 = sqlx::query_scalar(
            r#"INSERT INTO workspaces (name, description, icon, color, "accountId", "isDefault", "updatedAt")
               VALUES ($1,$2,$3,$4,$5,false,blinkora_now()) RETURNING id"#,
        )
        .bind(imported_name)
        .bind(description)
        .bind(icon)
        .bind(color)
        .bind(user.id)
        .fetch_one(&mut *tx)
        .await
        .map_err(internal_error)?;
        imported_workspace_ids.push(new_workspace_id);

        let mut tag_id_map: HashMap<i32, i32> = HashMap::new();
        for tag in item
            .get("tags")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            let old_id = tag.get("id").and_then(Value::as_i64).unwrap_or_default() as i32;
            let name = tag.get("name").and_then(Value::as_str).unwrap_or("");
            let icon = tag.get("icon").and_then(Value::as_str).unwrap_or("");
            let sort_order = tag.get("sortOrder").and_then(Value::as_i64).unwrap_or(0) as i32;
            let new_tag_id: i32 = sqlx::query_scalar(
                r#"INSERT INTO tag (name, icon, parent, "accountId", "workspaceId", "sortOrder", "updatedAt")
                   VALUES ($1,$2,0,$3,$4,$5,blinkora_now()) RETURNING id"#,
            )
            .bind(name)
            .bind(icon)
            .bind(user.id)
            .bind(new_workspace_id)
            .bind(sort_order)
            .fetch_one(&mut *tx)
            .await
            .map_err(internal_error)?;
            if old_id > 0 {
                tag_id_map.insert(old_id, new_tag_id);
            }
        }
        for tag in item
            .get("tags")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            let old_id = tag.get("id").and_then(Value::as_i64).unwrap_or_default() as i32;
            let old_parent = tag
                .get("parent")
                .and_then(Value::as_i64)
                .unwrap_or_default() as i32;
            let Some(new_id) = tag_id_map.get(&old_id).copied() else {
                continue;
            };
            let Some(new_parent) = tag_id_map.get(&old_parent).copied() else {
                continue;
            };
            sqlx::query(r#"UPDATE tag SET parent=$1, "updatedAt"=blinkora_now() WHERE id=$2"#)
                .bind(new_parent)
                .bind(new_id)
                .execute(&mut *tx)
                .await
                .map_err(internal_error)?;
        }

        let mut note_id_map: HashMap<i32, i32> = HashMap::new();
        for note in item
            .get("notes")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            let old_id = note.get("id").and_then(Value::as_i64).unwrap_or_default() as i32;
            let content = replace_attachment_paths(
                note.get("content").and_then(Value::as_str).unwrap_or(""),
                attachment_path_map,
            );
            let note_type = note.get("type").and_then(Value::as_i64).unwrap_or(0) as i32;
            let is_archived = note
                .get("isArchived")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let is_recycle = note
                .get("isRecycle")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let is_top = note.get("isTop").and_then(Value::as_bool).unwrap_or(false);
            let is_reviewed = note
                .get("isReviewed")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let metadata = note.get("metadata").cloned();
            let sort_order = note.get("sortOrder").and_then(Value::as_i64).unwrap_or(0) as i32;
            let (created_at, updated_at) = imported_note_timestamps(note);
            let new_note_id: i32 = sqlx::query_scalar(
                r#"INSERT INTO notes (type, content, "isArchived", "isRecycle", "isTop", "isReviewed", metadata, "accountId", "workspaceId", "sortOrder", "createdAt", "updatedAt")
                   VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id"#,
            )
            .bind(note_type)
            .bind(content)
            .bind(is_archived)
            .bind(is_recycle)
            .bind(is_top)
            .bind(is_reviewed)
            .bind(metadata)
            .bind(user.id)
            .bind(new_workspace_id)
            .bind(sort_order)
            .bind(created_at)
            .bind(updated_at)
            .fetch_one(&mut *tx)
            .await
            .map_err(internal_error)?;
            if old_id > 0 {
                note_id_map.insert(old_id, new_note_id);
            }
            imported_note_count += 1;
        }

        for note in item
            .get("notes")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            let old_note_id = note.get("id").and_then(Value::as_i64).unwrap_or_default() as i32;
            let Some(new_note_id) = note_id_map.get(&old_note_id).copied() else {
                continue;
            };
            for old_tag_id in note
                .get("tagIds")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
            {
                let old_tag_id = old_tag_id.as_i64().unwrap_or_default() as i32;
                let Some(new_tag_id) = tag_id_map.get(&old_tag_id).copied() else {
                    continue;
                };
                sqlx::query(r#"INSERT INTO "tagsToNote" ("noteId","tagId") VALUES ($1,$2) ON CONFLICT DO NOTHING"#)
                    .bind(new_note_id)
                    .bind(new_tag_id)
                    .execute(&mut *tx)
                    .await
                    .map_err(internal_error)?;
            }
        }

        for attachment in item
            .get("attachments")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            let old_note_id = attachment
                .get("noteId")
                .and_then(Value::as_i64)
                .map(|value| value as i32);
            let new_note_id = old_note_id.and_then(|id| note_id_map.get(&id).copied());
            let name = attachment.get("name").and_then(Value::as_str).unwrap_or("");
            let old_path = attachment.get("path").and_then(Value::as_str).unwrap_or("");
            let path = attachment_path_map
                .get(old_path)
                .map(String::as_str)
                .unwrap_or(old_path);
            let size = attachment
                .get("size")
                .and_then(Value::as_str)
                .and_then(|value| value.parse::<i64>().ok())
                .unwrap_or(0);
            let kind = attachment.get("type").and_then(Value::as_str).unwrap_or("");
            let sort_order = attachment
                .get("sortOrder")
                .and_then(Value::as_i64)
                .unwrap_or(0) as i32;
            let prefix = attachment
                .get("perfixPath")
                .and_then(Value::as_str)
                .unwrap_or("");
            let depth = attachment
                .get("depth")
                .and_then(Value::as_i64)
                .map(|value| value as i32);
            let metadata = attachment.get("metadata").cloned();
            sqlx::query(
                r#"INSERT INTO attachments (name, path, size, type, "noteId", "accountId", "workspaceId", "sortOrder", "perfixPath", depth, metadata, "updatedAt")
                   VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,blinkora_now())"#,
            )
            .bind(name)
            .bind(path)
            .bind(size)
            .bind(kind)
            .bind(new_note_id)
            .bind(user.id)
            .bind(new_workspace_id)
            .bind(sort_order)
            .bind(prefix)
            .bind(depth)
            .bind(metadata)
            .execute(&mut *tx)
            .await
            .map_err(internal_error)?;
            imported_attachment_count += 1;
        }

        for reference in item
            .get("noteReferences")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            let old_from = reference
                .get("fromNoteId")
                .and_then(Value::as_i64)
                .unwrap_or_default() as i32;
            let old_to = reference
                .get("toNoteId")
                .and_then(Value::as_i64)
                .unwrap_or_default() as i32;
            let Some(new_from) = note_id_map.get(&old_from).copied() else {
                continue;
            };
            let Some(new_to) = note_id_map.get(&old_to).copied() else {
                continue;
            };
            sqlx::query(r#"INSERT INTO "noteReference" ("fromNoteId","toNoteId") VALUES ($1,$2) ON CONFLICT DO NOTHING"#)
                .bind(new_from)
                .bind(new_to)
                .execute(&mut *tx)
                .await
                .map_err(internal_error)?;
        }

        let mut comment_id_map: HashMap<i32, i32> = HashMap::new();
        for comment in item
            .get("comments")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            let old_id = comment
                .get("id")
                .and_then(Value::as_i64)
                .unwrap_or_default() as i32;
            let old_note_id = comment
                .get("noteId")
                .and_then(Value::as_i64)
                .unwrap_or_default() as i32;
            let Some(new_note_id) = note_id_map.get(&old_note_id).copied() else {
                continue;
            };
            let content = comment.get("content").and_then(Value::as_str).unwrap_or("");
            let kind = comment
                .get("kind")
                .and_then(Value::as_str)
                .unwrap_or("annotation");
            let status = comment
                .get("status")
                .and_then(Value::as_str)
                .unwrap_or("open");
            let metadata = comment.get("metadata").cloned();
            let new_comment_id: i32 = sqlx::query_scalar(
                r#"INSERT INTO comments (content, kind, status, metadata, "accountId", "noteId", "workspaceId", "parentId", "updatedAt")
                   VALUES ($1,$2,$3,$4,$5,$6,$7,NULL,blinkora_now()) RETURNING id"#,
            )
            .bind(content)
            .bind(kind)
            .bind(status)
            .bind(metadata)
            .bind(user.id)
            .bind(new_note_id)
            .bind(new_workspace_id)
            .fetch_one(&mut *tx)
            .await
            .map_err(internal_error)?;
            if old_id > 0 {
                comment_id_map.insert(old_id, new_comment_id);
            }
        }
        for comment in item
            .get("comments")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            let old_id = comment
                .get("id")
                .and_then(Value::as_i64)
                .unwrap_or_default() as i32;
            let old_parent = comment
                .get("parentId")
                .and_then(Value::as_i64)
                .unwrap_or_default() as i32;
            let Some(new_id) = comment_id_map.get(&old_id).copied() else {
                continue;
            };
            let Some(new_parent) = comment_id_map.get(&old_parent).copied() else {
                continue;
            };
            sqlx::query(
                r#"UPDATE comments SET "parentId"=$1, "updatedAt"=blinkora_now() WHERE id=$2"#,
            )
            .bind(new_parent)
            .bind(new_id)
            .execute(&mut *tx)
            .await
            .map_err(internal_error)?;
        }

        for history in item
            .get("noteHistory")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            let old_note_id = history
                .get("noteId")
                .and_then(Value::as_i64)
                .unwrap_or_default() as i32;
            let Some(new_note_id) = note_id_map.get(&old_note_id).copied() else {
                continue;
            };
            let content = history.get("content").and_then(Value::as_str).unwrap_or("");
            let metadata = history.get("metadata").cloned();
            let version = history.get("version").and_then(Value::as_i64).unwrap_or(1) as i32;
            sqlx::query(
                r#"INSERT INTO "noteHistory" ("noteId", content, metadata, version, "accountId", "workspaceId")
                   VALUES ($1,$2,$3,$4,$5,$6)"#,
            )
            .bind(new_note_id)
            .bind(content)
            .bind(metadata)
            .bind(version)
            .bind(user.id)
            .bind(new_workspace_id)
            .execute(&mut *tx)
            .await
            .map_err(internal_error)?;
        }

        for log in item
            .get("operationLogs")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            let old_note_id = log
                .get("noteId")
                .and_then(Value::as_i64)
                .unwrap_or_default() as i32;
            let new_note_id = note_id_map.get(&old_note_id).copied();
            let mut details = log.get("details").cloned().unwrap_or_else(|| json!({}));
            if !details.is_object() {
                details = json!({ "value": details });
            }
            if let Some(object) = details.as_object_mut() {
                object.insert(
                    "originalActor".to_string(),
                    json!({
                        "accountId": log.get("actorAccountId").cloned().unwrap_or(Value::Null),
                        "agentTokenId": log.get("actorAgentTokenId").cloned().unwrap_or(Value::Null)
                    }),
                );
                if old_note_id > 0 && new_note_id.is_none() {
                    object.insert("originalNoteId".to_string(), json!(old_note_id));
                }
            }
            let actor_type = log
                .get("actorType")
                .and_then(Value::as_str)
                .unwrap_or("user");
            let actor_label = log.get("actorLabel").and_then(Value::as_str).unwrap_or("");
            let action = log.get("action").and_then(Value::as_str).unwrap_or("");
            let note_type = log
                .get("noteType")
                .and_then(Value::as_i64)
                .map(|value| value as i32);
            let note_title = log.get("noteTitle").and_then(Value::as_str).unwrap_or("");
            let changed_fields = log
                .get("changedFields")
                .cloned()
                .unwrap_or_else(|| json!([]));
            let summary = log.get("summary").and_then(Value::as_str).unwrap_or("");
            let created_at = log
                .get("createdAt")
                .and_then(Value::as_str)
                .map(str::to_string);
            sqlx::query(
                r#"INSERT INTO "operationLog"
                   ("accountId", "workspaceId", "actorType", "actorAccountId", "actorAgentTokenId",
                    "actorLabel", action, "noteId", "noteType", "noteTitle", "changedFields", summary, details, "createdAt")
                   VALUES ($1,$2,$3,$4,NULL,$5,$6,$7,$8,$9,$10,$11,$12,COALESCE($13, blinkora_now()))"#,
            )
            .bind(user.id)
            .bind(new_workspace_id)
            .bind(actor_type)
            .bind(Some(user.id))
            .bind(actor_label)
            .bind(action)
            .bind(new_note_id)
            .bind(note_type)
            .bind(note_title)
            .bind(changed_fields)
            .bind(summary)
            .bind(details)
            .bind(created_at)
            .execute(&mut *tx)
            .await
            .map_err(internal_error)?;
        }

        for config in item
            .get("configs")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            let key = config.get("key").and_then(Value::as_str).unwrap_or("");
            let value = config.get("config").cloned();
            if key.is_empty() {
                continue;
            }
            sqlx::query(
                r#"INSERT INTO config (key, config, "userId", "workspaceId") VALUES ($1,$2,$3,$4)"#,
            )
            .bind(key)
            .bind(value)
            .bind(user.id)
            .bind(new_workspace_id)
            .execute(&mut *tx)
            .await
            .map_err(internal_error)?;
        }
    }

    file_staging.activate().map_err(internal_error)?;
    tx.commit().await.map_err(internal_error)?;
    file_staging.finish();

    Ok(Json(json!({
        "success": true,
        "mode": mode,
        "workspaceIds": imported_workspace_ids,
        "workspaceCount": imported_workspace_ids.len(),
        "noteCount": imported_note_count,
        "attachmentCount": imported_attachment_count,
        "restoredAttachmentFiles": restored_attachment_files,
        "missingAttachmentFiles": missing_attachment_files
    })))
}

fn workspace_export_range(scope: &str, input: &Value) -> anyhow::Result<Option<(i64, i64)>> {
    if scope != "workspace" {
        return Ok(None);
    }
    let parse = |key: &str| -> anyhow::Result<Option<i64>> {
        match input.get(key) {
            None | Some(Value::Null) => Ok(None),
            Some(Value::String(s)) if s.trim().is_empty() => Ok(None),
            Some(Value::String(s)) => Ok(Some(
                chrono::DateTime::parse_from_rfc3339(s.trim())
                    .with_context(|| format!("invalid {key}"))?
                    .timestamp_micros(),
            )),
            _ => bail!("invalid {key}"),
        }
    };
    match (parse("startDate")?, parse("endDate")?) {
        (None, None) => Ok(None),
        (Some(start), Some(end)) if start <= end => Ok(Some((start, end))),
        _ => bail!("invalid workspace export date range"),
    }
}

fn export_markdown(ctx: ProcedureContext, input: Value) -> ProcedureFuture {
    async move {
        let user = ctx.user.as_ref().ok_or_else(|| anyhow!("Unauthorized"))?;
        let ws = workspace_id(&ctx).await?;
        let format = input.get("format").and_then(Value::as_str).unwrap_or("markdown");
        let scope = input.get("scope").and_then(Value::as_str).unwrap_or("workspace");
        if format != "markdown" && format != "json" {
            bail!("unsupported export format");
        }
        if scope != "workspace" && scope != "full" {
            bail!("unsupported export scope");
        }
        let range = workspace_export_range(scope, &input)?;
        let _write_guard = ctx.state.write_guard().await;
        let mut tx = ctx.state.pool().begin().await?;
        let workspaces = if scope == "full" {
            sqlx::query(r#"SELECT id, name, description, icon, color, "isDefault", "createdAt", "updatedAt" FROM workspaces WHERE "accountId"=$1 ORDER BY "isDefault" DESC, id ASC"#)
                .bind(user.id)
                .fetch_all(&mut *tx)
                .await?
        } else {
            sqlx::query(r#"SELECT id, name, description, icon, color, "isDefault", "createdAt", "updatedAt" FROM workspaces WHERE "accountId"=$1 AND id=$2"#)
                .bind(user.id)
                .bind(ws)
                .fetch_all(&mut *tx)
                .await?
        };
        let mut manifest_workspaces = Vec::new();
        let mut markdown_files: Vec<MarkdownExportFile> = Vec::new();
        let mut note_count = 0usize;
        let mut attachment_count = 0usize;
        for workspace in workspaces {
            let workspace_id: i32 = workspace.get("id");
            let notes = sqlx::query(
                r#"SELECT id, type, content, "isArchived", "isRecycle", "isTop", "isReviewed", metadata, "sortOrder", "createdAt", "updatedAt"
                   FROM notes WHERE "accountId"=$1 AND "workspaceId"=$2
                     AND ($3 IS NULL OR blinkora_timestamp_micros("createdAt") BETWEEN $3 AND $4)
                   ORDER BY "createdAt" ASC, id ASC"#,
            )
            .bind(user.id)
            .bind(workspace_id)
            .bind(range.map(|(start, _)| start))
            .bind(range.map(|(_, end)| end))
            .fetch_all(&mut *tx)
            .await?;
            let note_ids: Vec<i32> = notes.iter().map(|row| row.get::<i32, _>("id")).collect();
            // NULL means a complete workspace. An empty JSON array means no notes matched.
            let scoped_ids = range.map(|_| crate::db::json_array(&note_ids));
            let mut attachments = sqlx::query(
                r#"SELECT id, name, path, CAST(size AS TEXT) AS size, type, "noteId", "sortOrder", "perfixPath", depth, metadata, "createdAt", "updatedAt"
                   FROM attachments WHERE "accountId"=$1 AND "workspaceId"=$2 ORDER BY id ASC"#,
            )
            .bind(user.id)
            .bind(workspace_id)
            .fetch_all(&mut *tx)
            .await?;
            // A file can be referenced by several notes but only has one stored owner.
            // When that owner was excluded, link the file to a selected note on restore.
            let mut shared_owners = HashMap::new();
            if range.is_some() {
                let selected: HashSet<i32> = note_ids.iter().copied().collect();
                let mut referenced = HashMap::new();
                for note in &notes {
                    for path in super::notes::extract_attachment_paths(note.get("content")) {
                        referenced.entry(path).or_insert(note.get::<i32, _>("id"));
                    }
                }
                attachments.retain(|row| {
                    if row.get::<Option<i32>, _>("noteId").is_some_and(|id| selected.contains(&id)) {
                        return true;
                    }
                    let Some(&owner) = referenced.get(row.get::<&str, _>("path")) else {
                        return false;
                    };
                    shared_owners.insert(row.get::<i32, _>("id"), owner);
                    true
                });
            }
            let mut tags = sqlx::query(
                r#"SELECT id, name, icon, parent, "sortOrder", "createdAt", "updatedAt"
                   FROM tag WHERE "accountId"=$1 AND "workspaceId"=$2 ORDER BY parent ASC, "sortOrder" ASC, id ASC"#,
            )
            .bind(user.id)
            .bind(workspace_id)
            .fetch_all(&mut *tx)
            .await?;
            let configs = sqlx::query(
                r#"SELECT id, key, config FROM config WHERE "userId"=$1 AND "workspaceId"=$2 AND $3 ORDER BY id ASC"#,
            )
            .bind(user.id)
            .bind(workspace_id)
            .bind(range.is_none())
            .fetch_all(&mut *tx)
            .await?;
            let tag_links = if note_ids.is_empty() {
                Vec::new()
            } else {
                sqlx::query(r#"SELECT "noteId", "tagId" FROM "tagsToNote" WHERE "noteId" IN (SELECT value FROM json_each($1))"#)
                    .bind(crate::db::json_array(&note_ids))
                    .fetch_all(&mut *tx)
                    .await?
            };
            let comments = if note_ids.is_empty() {
                Vec::new()
            } else {
                sqlx::query(
                    r#"SELECT id, "noteId", content, kind, status, metadata, "parentId", "createdAt", "updatedAt"
                       FROM comments WHERE "noteId" IN (SELECT value FROM json_each($1)) AND "workspaceId"=$2 ORDER BY "createdAt" ASC, id ASC"#,
                )
                .bind(crate::db::json_array(&note_ids))
                .bind(workspace_id)
                .fetch_all(&mut *tx)
                .await?
            };
            let note_references = if note_ids.is_empty() {
                Vec::new()
            } else {
                sqlx::query(
                    r#"SELECT id, "fromNoteId", "toNoteId", "createdAt"
                       FROM "noteReference" WHERE "fromNoteId" IN (SELECT value FROM json_each($1)) AND "toNoteId" IN (SELECT value FROM json_each($1))
                       ORDER BY "createdAt" ASC, id ASC"#,
                )
                .bind(crate::db::json_array(&note_ids))
                .fetch_all(&mut *tx)
                .await?
            };
            let note_history = if note_ids.is_empty() {
                Vec::new()
            } else {
                sqlx::query(
                    r#"SELECT id, "noteId", content, metadata, version, "createdAt"
                       FROM "noteHistory" WHERE "noteId" IN (SELECT value FROM json_each($1)) AND "accountId"=$2 AND "workspaceId"=$3
                       ORDER BY "noteId" ASC, version ASC, id ASC"#,
                )
                .bind(crate::db::json_array(&note_ids))
                .bind(user.id)
                .bind(workspace_id)
                .fetch_all(&mut *tx)
                .await?
            };
            let operation_logs = if format == "json" {
                sqlx::query(
                    r#"SELECT id, "actorType", "actorAccountId", "actorAgentTokenId", "actorLabel",
                              action, "noteId", "noteType", "noteTitle", "changedFields", summary, details, "createdAt"
                       FROM "operationLog" WHERE "accountId"=$1 AND "workspaceId"=$2
                         AND ($3 IS NULL OR "noteId" IN (SELECT value FROM json_each($3)))
                       ORDER BY id ASC"#,
                )
                .bind(user.id)
                .bind(workspace_id)
                .bind(scoped_ids.as_deref())
                .fetch_all(&mut *tx)
                .await?
            } else {
                Vec::new()
            };
            let mut tag_ids_by_note: HashMap<i32, Vec<i32>> = HashMap::new();
            for row in tag_links {
                tag_ids_by_note
                    .entry(row.get::<i32, _>("noteId"))
                    .or_default()
                    .push(row.get::<i32, _>("tagId"));
            }
            if range.is_some() {
                let parents: HashMap<i32, i32> = tags.iter()
                    .map(|row| (row.get("id"), row.get("parent")))
                    .collect();
                let mut used = HashSet::new();
                for mut id in tag_ids_by_note.values().flatten().copied() {
                    while id > 0 && used.insert(id) {
                        id = parents.get(&id).copied().unwrap_or_default();
                    }
                }
                tags.retain(|row| used.contains(&row.get::<i32, _>("id")));
            }
            note_count += notes.len();
            attachment_count += attachments.len();
            let mut manifest_notes = Vec::new();
            for row in notes {
                let note_id = row.get::<i32, _>("id");
                let content = row.get::<String, _>("content");
                let metadata = row.get::<Option<Value>, _>("metadata");
                if format == "markdown" {
                    markdown_files.push(MarkdownExportFile {
                        path: format!("markdown/workspace-{workspace_id}/note-{note_id}.md"),
                        content: markdown_note_content(&content, metadata.as_ref())?,
                    });
                }
                manifest_notes.push(json!({
                    "id": note_id,
                    "type": row.get::<i32, _>("type"),
                    "content": content,
                    "isArchived": row.get::<bool, _>("isArchived"),
                    "isRecycle": row.get::<bool, _>("isRecycle"),
                    "isTop": row.get::<bool, _>("isTop"),
                    "isReviewed": row.get::<bool, _>("isReviewed"),
                    "metadata": metadata,
                    "sortOrder": row.get::<i32, _>("sortOrder"),
                    "createdAt": row.get::<chrono::DateTime<chrono::Utc>, _>("createdAt"),
                    "updatedAt": row.get::<chrono::DateTime<chrono::Utc>, _>("updatedAt"),
                    "tagIds": tag_ids_by_note.get(&note_id).cloned().unwrap_or_default()
                }));
            }
            manifest_workspaces.push(json!({
                "workspace": {
                    "id": workspace_id,
                    "name": workspace.get::<String, _>("name"),
                    "description": workspace.get::<String, _>("description"),
                    "icon": workspace.get::<String, _>("icon"),
                    "color": workspace.get::<String, _>("color"),
                    "isDefault": workspace.get::<bool, _>("isDefault"),
                    "createdAt": workspace.get::<chrono::DateTime<chrono::Utc>, _>("createdAt"),
                    "updatedAt": workspace.get::<chrono::DateTime<chrono::Utc>, _>("updatedAt")
                },
                "notes": manifest_notes,
                "attachments": attachments.into_iter().map(|row| json!({
                    "id": row.get::<i32, _>("id"),
                    "name": row.get::<String, _>("name"),
                    "path": row.get::<String, _>("path"),
                    "size": row.get::<String, _>("size"),
                    "type": row.get::<String, _>("type"),
                    "noteId": shared_owners.get(&row.get::<i32, _>("id")).copied()
                        .or_else(|| row.get::<Option<i32>, _>("noteId")),
                    "sortOrder": row.get::<i32, _>("sortOrder"),
                    "perfixPath": row.get::<Option<String>, _>("perfixPath"),
                    "depth": row.get::<Option<i32>, _>("depth"),
                    "metadata": row.get::<Option<Value>, _>("metadata"),
                    "createdAt": row.get::<chrono::DateTime<chrono::Utc>, _>("createdAt"),
                    "updatedAt": row.get::<chrono::DateTime<chrono::Utc>, _>("updatedAt")
                })).collect::<Vec<_>>(),
                "tags": tags.into_iter().map(|row| json!({
                    "id": row.get::<i32, _>("id"),
                    "name": row.get::<String, _>("name"),
                    "icon": row.get::<String, _>("icon"),
                    "parent": row.get::<i32, _>("parent"),
                    "sortOrder": row.get::<i32, _>("sortOrder"),
                    "createdAt": row.get::<chrono::DateTime<chrono::Utc>, _>("createdAt"),
                    "updatedAt": row.get::<chrono::DateTime<chrono::Utc>, _>("updatedAt")
                })).collect::<Vec<_>>(),
                "configs": configs.into_iter().map(|row| json!({
                    "id": row.get::<i32, _>("id"),
                    "key": row.get::<String, _>("key"),
                    "config": row.get::<Option<Value>, _>("config")
                })).collect::<Vec<_>>(),
                "comments": comments.into_iter().map(|row| json!({
                    "id": row.get::<i32, _>("id"),
                    "noteId": row.get::<i32, _>("noteId"),
                    "content": row.get::<String, _>("content"),
                    "kind": row.get::<String, _>("kind"),
                    "status": row.get::<String, _>("status"),
                    "metadata": row.get::<Option<Value>, _>("metadata"),
                    "parentId": row.get::<Option<i32>, _>("parentId"),
                    "createdAt": row.get::<chrono::DateTime<chrono::Utc>, _>("createdAt"),
                    "updatedAt": row.get::<chrono::DateTime<chrono::Utc>, _>("updatedAt")
                })).collect::<Vec<_>>(),
                "noteReferences": note_references.into_iter().map(|row| json!({
                    "id": row.get::<i32, _>("id"),
                    "fromNoteId": row.get::<i32, _>("fromNoteId"),
                    "toNoteId": row.get::<i32, _>("toNoteId"),
                    "createdAt": row.get::<chrono::DateTime<chrono::Utc>, _>("createdAt")
                })).collect::<Vec<_>>(),
                "noteHistory": note_history.into_iter().map(|row| json!({
                    "id": row.get::<i32, _>("id"),
                    "noteId": row.get::<i32, _>("noteId"),
                    "content": row.get::<String, _>("content"),
                    "metadata": row.get::<Option<Value>, _>("metadata"),
                    "version": row.get::<i32, _>("version"),
                    "createdAt": row.get::<chrono::DateTime<chrono::Utc>, _>("createdAt")
                })).collect::<Vec<_>>(),
                "operationLogs": operation_logs.into_iter().map(|row| json!({
                    "id": row.get::<i32, _>("id"),
                    "actorType": row.get::<String, _>("actorType"),
                    "actorAccountId": row.get::<Option<i32>, _>("actorAccountId"),
                    "actorAgentTokenId": row.get::<Option<i32>, _>("actorAgentTokenId"),
                    "actorLabel": row.get::<String, _>("actorLabel"),
                    "action": row.get::<String, _>("action"),
                    "noteId": row.get::<Option<i32>, _>("noteId"),
                    "noteType": row.get::<Option<i32>, _>("noteType"),
                    "noteTitle": row.get::<String, _>("noteTitle"),
                    "changedFields": row.get::<Option<Value>, _>("changedFields"),
                    "summary": row.get::<String, _>("summary"),
                    "details": row.get::<Option<Value>, _>("details"),
                    "createdAt": row.get::<chrono::DateTime<chrono::Utc>, _>("createdAt")
                })).collect::<Vec<_>>()
            }));
        }
        tx.commit().await?;
        let mut manifest = json!({
            "schema": "blinkora.backup.v1",
            "app": "blinkora",
            "version": 1,
            "exportedAt": chrono::Utc::now(),
            "scope": scope,
            "format": format,
            "workspaceCount": manifest_workspaces.len(),
            "noteCount": note_count,
            "attachmentCount": attachment_count,
            "missingFileCount": 0,
            "workspaces": manifest_workspaces
        });
        let temp_dir = PathBuf::from(&ctx.state.config.data_dir).join("files").join("temp");
        fs::create_dir_all(&temp_dir)?;
        set_private_directory(&temp_dir)?;
        let file_name = format!(
            "blinkora-export-{}-{}.zip",
            chrono::Utc::now().timestamp_millis(),
            Uuid::new_v4().simple()
        );
        let archive_path = temp_dir.join(&file_name);
        let file = File::create(&archive_path)?;
        set_private_file(&archive_path)?;
        let mut zip = zip::ZipWriter::new(file);
        let options = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
        let s3_config = crate::s3::load_s3_config(&ctx.state).await?;
        let (attachment_file_count, missing_file_count) = add_attachment_files_to_zip(
            &mut zip,
            &mut manifest,
            &ctx.state.config.data_dir,
            s3_config.as_ref(),
            options,
        )
        .await?;
        if format == "markdown" {
            add_markdown_files_to_zip(&mut zip, &markdown_files, options)?;
        }
        manifest["attachmentFileCount"] = json!(attachment_file_count);
        manifest["missingFileCount"] = json!(missing_file_count);
        zip.start_file("manifest.json", options)?;
        zip.write_all(serde_json::to_string_pretty(&manifest)?.as_bytes())?;
        zip.finish()?;
        Ok(json!({
            "success": true,
            "downloadUrl": format!("/api/file/temp/{file_name}"),
            "fileCount": note_count,
            "workspaceCount": manifest["workspaceCount"],
            "attachmentCount": attachment_count,
            "missingFileCount": missing_file_count,
            "scope": scope
        }))
    }
    .boxed()
}

fn add_markdown_files_to_zip(
    zip: &mut zip::ZipWriter<File>,
    markdown_files: &[MarkdownExportFile],
    options: SimpleFileOptions,
) -> anyhow::Result<()> {
    for markdown_file in markdown_files {
        zip.start_file(&markdown_file.path, options)?;
        zip.write_all(markdown_file.content.as_bytes())?;
    }
    Ok(())
}

fn markdown_note_content(content: &str, metadata: Option<&Value>) -> anyhow::Result<String> {
    let frontmatter = note_properties_frontmatter(metadata)?;
    Ok(match frontmatter {
        Some(frontmatter) => format!("{frontmatter}{content}"),
        None => content.to_string(),
    })
}

fn note_properties_frontmatter(metadata: Option<&Value>) -> anyhow::Result<Option<String>> {
    let Some(properties) = metadata.and_then(|value| value.get("properties")) else {
        return Ok(None);
    };
    let Some(properties) = sanitize_note_properties(properties) else {
        return Ok(None);
    };
    let yaml = serde_yaml::to_string(&properties)?;
    if yaml.trim().is_empty() {
        return Ok(None);
    }
    Ok(Some(format!("---\n{}---\n\n", yaml.trim_end())))
}

fn sanitize_note_properties(properties: &Value) -> Option<Map<String, Value>> {
    let object = properties.as_object()?;
    let mut sanitized = Map::new();
    let mut keys = object.keys().collect::<Vec<_>>();
    keys.sort();

    for key in keys {
        let value = object.get(key)?;
        if is_supported_note_property_value(value) {
            sanitized.insert(key.to_string(), value.clone());
        }
    }

    if sanitized.is_empty() {
        None
    } else {
        Some(sanitized)
    }
}

fn is_supported_note_property_value(value: &Value) -> bool {
    match value {
        Value::Null | Value::Bool(_) | Value::String(_) => true,
        Value::Number(number) => number.as_f64().map(f64::is_finite).unwrap_or(true),
        Value::Array(items) => items.iter().all(Value::is_string),
        Value::Object(_) => false,
    }
}

async fn add_attachment_files_to_zip(
    zip: &mut zip::ZipWriter<File>,
    manifest: &mut Value,
    data_dir: &str,
    s3_config: Option<&crate::s3::S3Config>,
    options: SimpleFileOptions,
) -> anyhow::Result<(usize, usize)> {
    let mut attachment_file_count = 0usize;
    let mut missing_file_count = 0usize;
    let Some(workspaces) = manifest.get_mut("workspaces").and_then(Value::as_array_mut) else {
        return Ok((0, 0));
    };
    for workspace in workspaces {
        let workspace_id = workspace
            .get("workspace")
            .and_then(|value| value.get("id"))
            .and_then(Value::as_i64)
            .unwrap_or_default();
        let Some(attachments) = workspace
            .get_mut("attachments")
            .and_then(Value::as_array_mut)
        else {
            continue;
        };
        for attachment in attachments {
            if !is_restorable_attachment(attachment) {
                continue;
            }
            let path = attachment.get("path").and_then(Value::as_str).unwrap_or("");
            let Ok(content) = read_attachment_for_export(data_dir, path, s3_config).await else {
                missing_file_count += 1;
                attachment["fileMissing"] = json!(true);
                continue;
            };
            let attachment_id = attachment
                .get("id")
                .and_then(Value::as_i64)
                .unwrap_or_default();
            let name = sanitize_file_name(
                attachment
                    .get("name")
                    .and_then(Value::as_str)
                    .unwrap_or("attachment"),
            );
            let file_ref =
                format!("files/workspace-{workspace_id}/attachment-{attachment_id}/{name}");
            zip.start_file(&file_ref, options)?;
            zip.write_all(&content)?;
            attachment["fileRef"] = json!(file_ref);
            attachment_file_count += 1;
        }
    }
    Ok((attachment_file_count, missing_file_count))
}

async fn read_attachment_for_export(
    data_dir: &str,
    api_path: &str,
    s3_config: Option<&crate::s3::S3Config>,
) -> anyhow::Result<Vec<u8>> {
    if let Some(relative_path) = api_file_relative_path(api_path) {
        return Ok(tokio::fs::read(Path::new(data_dir).join("files").join(relative_path)).await?);
    }
    if let Some(key) = crate::attachment_files::s3_key_from_api_path(api_path) {
        let config = s3_config.context("S3 config is unavailable")?;
        return crate::s3::get_object(config, &key).await;
    }
    bail!("attachment path is not restorable")
}

fn read_zip_file(archive_bytes: &[u8], file_ref: &str) -> anyhow::Result<Vec<u8>> {
    let mut archive = zip::ZipArchive::new(Cursor::new(archive_bytes))?;
    let mut file = archive.by_name(file_ref)?;
    let mut content = Vec::new();
    file.read_to_end(&mut content)?;
    Ok(content)
}

fn validate_import_attachment_files(
    archive_bytes: &[u8],
    workspaces: &[&Value],
) -> anyhow::Result<()> {
    let mut archive = zip::ZipArchive::new(Cursor::new(archive_bytes))?;
    let mut file_refs = HashSet::new();
    for workspace in workspaces {
        for attachment in workspace
            .get("attachments")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            if !is_restorable_attachment(attachment) {
                continue;
            }
            let Some(file_ref) = attachment
                .get("fileRef")
                .and_then(Value::as_str)
                .filter(|value| !value.is_empty())
            else {
                bail!("backup attachment file is missing");
            };
            if !file_refs.insert(file_ref.to_string()) {
                continue;
            }
            let Ok(_) = archive.by_name(file_ref) else {
                bail!("backup attachment file is missing");
            };
        }
    }
    Ok(())
}

fn set_private_directory(path: &Path) -> anyhow::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mut permissions = fs::metadata(path)?.permissions();
        permissions.set_mode(0o700);
        fs::set_permissions(path, permissions)?;
    }
    Ok(())
}

fn set_private_file(path: &Path) -> anyhow::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mut permissions = fs::metadata(path)?.permissions();
        permissions.set_mode(0o600);
        fs::set_permissions(path, permissions)?;
    }
    Ok(())
}

fn imported_note_timestamps(note: &Value) -> (String, String) {
    let parse = |key: &str| {
        let value = note.get(key)?.as_str()?;
        chrono::DateTime::parse_from_rfc3339(value.trim())
            .ok()
            .map(|t| t.to_utc())
    };
    // Prefer the one surviving timestamp to inventing a recent edit for older backups.
    let updated = parse("updatedAt");
    let created = parse("createdAt")
        .or(updated)
        .unwrap_or_else(chrono::Utc::now);
    let updated = updated.unwrap_or(created);
    // Match blinkora_now() so SQLite text comparisons stay chronological.
    (
        created.to_rfc3339_opts(chrono::SecondsFormat::Micros, true),
        updated.to_rfc3339_opts(chrono::SecondsFormat::Micros, true),
    )
}

fn replace_attachment_paths(content: &str, path_map: &HashMap<String, String>) -> String {
    let mut next = content.to_string();
    for (old_path, new_path) in path_map {
        next = next.replace(old_path, new_path);
    }
    next
}

fn is_restorable_attachment(attachment: &Value) -> bool {
    let path = attachment.get("path").and_then(Value::as_str).unwrap_or("");
    let kind = attachment.get("type").and_then(Value::as_str).unwrap_or("");
    let name = attachment.get("name").and_then(Value::as_str).unwrap_or("");
    !path.is_empty()
        && kind != "folder"
        && name != ".folder"
        && (path.starts_with("/api/file/") || path.starts_with("/api/s3file/"))
}

fn api_file_relative_path(path: &str) -> Option<PathBuf> {
    let relative = path.strip_prefix("/api/file/")?;
    if relative.contains('\0')
        || relative.contains('\\')
        || relative.starts_with('/')
        || relative.split('/').any(|part| part == "..")
    {
        return None;
    }
    Some(PathBuf::from(relative))
}

fn sanitize_file_name(name: impl AsRef<str>) -> String {
    let name = name
        .as_ref()
        .rsplit('/')
        .next()
        .unwrap_or("")
        .rsplit('\\')
        .next()
        .unwrap_or("");
    let sanitized: String = name
        .chars()
        .map(|ch| {
            if ch.is_ascii_control()
                || ch.is_whitespace()
                || matches!(ch, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|')
            {
                '_'
            } else {
                ch
            }
        })
        .collect();
    let trimmed = sanitized.trim_matches('_');
    if trimmed.is_empty() {
        "attachment".to_string()
    } else {
        trimmed.to_string()
    }
}

fn read_manifest_from_zip(bytes: &[u8]) -> anyhow::Result<Value> {
    let cursor = Cursor::new(bytes);
    let mut archive = zip::ZipArchive::new(cursor)?;
    for name in ["manifest.json", "backup.json"] {
        if let Ok(mut file) = archive.by_name(name) {
            let mut content = String::new();
            file.read_to_string(&mut content)?;
            return Ok(serde_json::from_str(&content)?);
        }
    }
    bail!("backup manifest not found")
}

fn bad_request(error: impl std::fmt::Display) -> (StatusCode, Json<Value>) {
    (
        StatusCode::BAD_REQUEST,
        Json(json!({ "error": error.to_string() })),
    )
}

fn internal_error(error: impl std::fmt::Display) -> (StatusCode, Json<Value>) {
    (
        StatusCode::INTERNAL_SERVER_ERROR,
        Json(json!({ "error": error.to_string() })),
    )
}

#[cfg(test)]
mod tests {
    use super::{read_attachment_for_export, validate_import_attachment_files, ImportFileStaging};
    use crate::handlers::test_support::HandlerTestFixture;
    use axum::body::{to_bytes, Body};
    use axum::http::{Request, StatusCode};
    use serde_json::json;
    use std::io::Write;
    use tower::ServiceExt;

    #[test]
    fn workspace_export_rejects_invalid_or_partial_dates_instead_of_exporting_everything() {
        use super::workspace_export_range;
        for bounds in [
            json!({"startDate": "2025-01-01T00:00:00Z"}),
            json!({"startDate": "2025-01-01", "endDate": "2025-01-02"}),
            json!({"startDate": "2025-01-02T00:00:00Z", "endDate": "2025-01-01T00:00:00Z"}),
        ] {
            assert!(workspace_export_range("workspace", &bounds).is_err());
            assert_eq!(workspace_export_range("full", &bounds).unwrap(), None);
        }
        let empty = json!({"startDate": "", "endDate": null});
        assert_eq!(workspace_export_range("workspace", &empty).unwrap(), None);
    }

    async fn export_fixture(fixture: &HandlerTestFixture, input: serde_json::Value) -> Vec<u8> {
        let result = super::export_markdown(fixture.ctx.clone(), input).await.unwrap();
        let path = result["downloadUrl"].as_str().unwrap().strip_prefix("/api/file/").unwrap();
        std::fs::read(fixture.data_dir.join("files").join(path)).unwrap()
    }

    #[tokio::test]
    async fn workspace_date_export_keeps_only_selected_notes_and_their_restorable_data() {
        let fixture = HandlerTestFixture::new("backup-date-range").await;
        sqlx::raw_sql(&format!(
            r#"INSERT INTO notes (id, content, "accountId", "workspaceId", "createdAt", "updatedAt") VALUES
                 (1, 'before', {a}, {w}, '2025-01-01T15:59:59.999999Z', blinkora_now()),
                 (2, '[shared](/api/file/shared.txt)', {a}, {w}, '2025-01-01T16:00:00Z', blinkora_now()),
                 (3, 'last', {a}, {w}, '2025-01-02T23:59:59.999999+08:00', blinkora_now()),
                 (4, 'after', {a}, {w}, '2025-01-02T16:00:00Z', blinkora_now());
               INSERT INTO attachments (name, path, "noteId", "accountId", "workspaceId", "updatedAt") VALUES
                 ('shared.txt', '/api/file/shared.txt', 1, {a}, {w}, blinkora_now()),
                 ('direct.txt', '/api/file/direct.txt', 3, {a}, {w}, blinkora_now()),
                 ('other.txt', '/api/file/other.txt', 4, {a}, {w}, blinkora_now()),
                 ('unlinked.txt', '/api/file/unlinked.txt', NULL, {a}, {w}, blinkora_now());
               INSERT INTO tag (id, name, parent, "accountId", "workspaceId", "updatedAt") VALUES
                 (1, 'parent', 0, {a}, {w}, blinkora_now()), (2, 'child', 1, {a}, {w}, blinkora_now()),
                 (3, 'other', 0, {a}, {w}, blinkora_now());
               INSERT INTO "tagsToNote" ("noteId", "tagId") VALUES (2,2), (4,3);
               INSERT INTO config (key, "userId", "workspaceId") VALUES ('private', {a}, {w});
               INSERT INTO "noteReference" ("fromNoteId", "toNoteId") VALUES (2,3), (2,1), (4,3);
               INSERT INTO comments (content, "noteId", "workspaceId", "updatedAt")
                 SELECT content, id, {w}, blinkora_now() FROM notes;
               INSERT INTO "noteHistory" (content, "noteId", "accountId", "workspaceId", version)
                 SELECT content, id, {a}, {w}, 1 FROM notes;
               INSERT INTO "operationLog" ("noteId", "accountId", "workspaceId")
                 SELECT id, {a}, {w} FROM notes;"#,
            a = fixture.account_id, w = fixture.workspace_id,
        )).execute(&fixture.pool).await.unwrap();
        let files = fixture.data_dir.join("files");
        std::fs::create_dir_all(&files).unwrap();
        for name in ["shared.txt", "direct.txt", "other.txt", "unlinked.txt"] {
            std::fs::write(files.join(name), name.as_bytes()).unwrap();
        }
        let mut input = json!({
            "scope": "workspace", "format": "json", "startDate": "2025-01-02T00:00:00+08:00",
            "endDate": "2025-01-02T15:59:59.999999Z"
        });
        let bytes = export_fixture(&fixture, input.clone()).await;
        let manifest = super::read_manifest_from_zip(&bytes).unwrap();
        let ws = &manifest["workspaces"][0];
        assert_eq!(manifest["attachmentFileCount"], 2);
        assert_eq!(manifest["noteCount"], 2);
        assert_eq!(ws["attachments"][0]["noteId"], 2);
        assert_eq!(ws["attachments"][1]["noteId"], 3);
        assert_eq!(ws["configs"], json!([]));
        assert_eq!(ws["noteReferences"].as_array().unwrap().len(), 1);
        assert_eq!(ws["tags"].as_array().unwrap().len(), 2);
        for name in ["comments", "noteHistory", "operationLogs"] {
            let mut ids: Vec<_> = ws[name].as_array().unwrap().iter()
                .map(|v| v["noteId"].as_i64().unwrap()).collect();
            ids.sort();
            assert_eq!(ids, [2, 3]);
        }
        input["format"] = json!("markdown");
        let md = export_fixture(&fixture, input.clone()).await;
        let path = format!("markdown/workspace-{}/note-", fixture.workspace_id);
        assert!(super::read_zip_file(&md, &format!("{path}2.md")).is_ok());
        assert!(super::read_zip_file(&md, &format!("{path}1.md")).is_err());
        input["format"] = json!("json");
        input["startDate"] = json!("2028-01-01T00:00:00Z");
        input["endDate"] = json!("2028-02-01T00:00:00Z");
        let empty = export_fixture(&fixture, input.clone()).await;
        let empty = super::read_manifest_from_zip(&empty).unwrap();
        for key in ["notes", "attachments", "operationLogs", "comments", "tags", "configs"] {
            assert_eq!(empty["workspaces"][0][key], json!([]));
        }
        input["scope"] = json!("full");
        for complete in [input, json!({"scope": "workspace", "format": "json"})] {
            let archive = export_fixture(&fixture, complete).await;
            let all = super::read_manifest_from_zip(&archive).unwrap();
            assert_eq!(all["noteCount"], 4);
            assert_eq!(all["attachmentFileCount"], 4);
            assert_eq!(all["workspaces"][0]["operationLogs"].as_array().unwrap().len(), 4);
            assert_eq!(all["workspaces"][0]["configs"].as_array().unwrap().len(), 1);
        }
        assert_eq!(post_archive(&fixture, &bytes).await.status(), StatusCode::OK);
        let restored: (String, String) = sqlx::query_as(
            r#"SELECT n.content, a.path FROM notes n JOIN attachments a ON a."noteId"=n.id
               WHERE n."workspaceId"<>$1 AND a.name='shared.txt'"#,
        ).bind(fixture.workspace_id).fetch_one(&fixture.pool).await.unwrap();
        assert_ne!(restored.1, "/api/file/shared.txt");
        assert_eq!(restored.0, format!("[shared]({})", restored.1));
        fixture.cleanup().await;
    }

    fn backup_archive(file_ref: Option<&str>, bytes: &[u8]) -> (Vec<u8>, serde_json::Value) {
        let mut attachment = json!({
            "name": "evidence.txt",
            "path": "/api/s3file/source/evidence.txt",
            "noteId": 1,
            "type": "text/plain"
        });
        if let Some(file_ref) = file_ref {
            attachment["fileRef"] = json!(file_ref);
        }
        let workspace = json!({
            "notes": [{
                "id": 1,
                "content": "[attachment](/api/s3file/source/evidence.txt)",
                "createdAt": "2015-01-03T05:15:12.123+08:00",
                "updatedAt": "2017-09-22T12:52:21.987654Z"
            }],
            "attachments": [attachment]
        });
        let cursor = std::io::Cursor::new(Vec::new());
        let mut zip = zip::ZipWriter::new(cursor);
        if let Some(file_ref) = file_ref {
            let options = zip::write::SimpleFileOptions::default()
                .compression_method(zip::CompressionMethod::Stored);
            zip.start_file(file_ref, options).unwrap();
            zip.write_all(bytes).unwrap();
        }
        zip.start_file("manifest.json", zip::write::SimpleFileOptions::default())
            .unwrap();
        zip.write_all(
            serde_json::to_string(&json!({
                "schema": "blinkora.backup.v1",
                "workspaces": [workspace.clone()]
            }))
            .unwrap()
            .as_bytes(),
        )
        .unwrap();
        let bytes = zip.finish().unwrap().into_inner();
        (bytes, workspace)
    }

    fn multipart_import_body(boundary: &str, archive: &[u8]) -> Vec<u8> {
        let mut body = Vec::new();
        write!(
            body,
            "--{boundary}\r\nContent-Disposition: form-data; name=\"mode\"\r\n\r\nworkspace\r\n"
        )
        .unwrap();
        write!(
            body,
            "--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"backup.zip\"\r\nContent-Type: application/zip\r\n\r\n"
        )
        .unwrap();
        body.extend_from_slice(archive);
        write!(body, "\r\n--{boundary}--\r\n").unwrap();
        body
    }

    #[test]
    fn import_preflight_requires_every_restorable_attachment_file() {
        let (archive, workspace) = backup_archive(None, &[]);
        let selected = vec![&workspace];

        let error = validate_import_attachment_files(&archive, &selected).unwrap_err();

        assert_eq!(error.to_string(), "backup attachment file is missing");
    }

    #[test]
    fn import_preflight_reads_complete_attachment_files() {
        let file_ref = "files/workspace-1/attachment-1/evidence.txt";
        let (archive, workspace) = backup_archive(Some(file_ref), b"isolated attachment bytes");
        let selected = vec![&workspace];

        validate_import_attachment_files(&archive, &selected).unwrap();
    }

    async fn post_archive(
        fixture: &HandlerTestFixture,
        archive: &[u8],
    ) -> axum::response::Response {
        let boundary = "blinkora-import-safety-boundary";
        let token = crate::auth::generate_jwt(
            fixture.account_id,
            "owner",
            "Owner",
            "superadmin",
            &fixture.ctx.state.config.auth_secret,
        )
        .unwrap();
        super::router()
            .with_state(fixture.ctx.state.clone())
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/import")
                    .header("authorization", format!("Bearer {token}"))
                    .header(
                        "content-type",
                        format!("multipart/form-data; boundary={boundary}"),
                    )
                    .body(Body::from(multipart_import_body(boundary, archive)))
                    .unwrap(),
            )
            .await
            .unwrap()
    }

    #[test]
    fn note_timestamps_fall_back_to_available_date_or_import_time() {
        let date = "2011-06-12T17:00:00Z";
        for note in [
            json!({"createdAt": date}),
            json!({"createdAt": "bad date", "updatedAt": date}),
            json!({"createdAt": date, "updatedAt": null}),
        ] {
            let (created, updated) = super::imported_note_timestamps(&note);
            assert_eq!(created, "2011-06-12T17:00:00.000000Z");
            assert_eq!(updated, created);
        }
        for note in [json!({}), json!({"createdAt": 7, "updatedAt": "invalid"})] {
            let before = chrono::Utc::now().timestamp_micros();
            let (created, updated) = super::imported_note_timestamps(&note);
            let after = chrono::Utc::now().timestamp_micros();
            let actual = chrono::DateTime::parse_from_rfc3339(&created).unwrap();
            assert!((before..=after).contains(&actual.timestamp_micros()));
            assert_eq!(updated, created);
        }
    }

    #[tokio::test]
    async fn import_above_default_body_limit_restores_note_dates_and_attachment() {
        let fixture = HandlerTestFixture::new("backup-large").await;
        let payload = vec![b'x'; 2 * 1024 * 1024 + 1];
        let (archive, _) = backup_archive(Some("files/evidence.txt"), &payload);
        assert!(archive.len() > 2 * 1024 * 1024);
        let response = post_archive(&fixture, &archive).await;
        assert_eq!(response.status(), StatusCode::OK);

        let (created, updated, content, path): (String, String, String, String) = sqlx::query_as(
            r#"SELECT n."createdAt", n."updatedAt", n.content, a.path
               FROM notes n JOIN attachments a ON a."noteId" = n.id"#,
        )
        .fetch_one(&fixture.pool)
        .await
        .unwrap();
        assert_eq!(created, "2015-01-02T21:15:12.123000Z");
        assert_eq!(updated, "2017-09-22T12:52:21.987654Z");
        assert_eq!(content, format!("[attachment]({path})"));
        let name = path.strip_prefix("/api/file/").unwrap();
        let restored = std::fs::read(fixture.data_dir.join("files").join(name)).unwrap();
        assert!(restored == payload);
        fixture.cleanup().await;
    }

    #[tokio::test]
    async fn incomplete_import_returns_bad_request_before_database_or_file_writes() {
        let fixture = HandlerTestFixture::new("backup-missing-attachment").await;
        let workspace_count_before: i64 = sqlx::query_scalar("SELECT count(*) FROM workspaces")
            .fetch_one(&fixture.pool)
            .await
            .unwrap();
        let (archive, _) = backup_archive(None, &[]);
        let response = post_archive(&fixture, &archive).await;

        assert_eq!(response.status(), StatusCode::BAD_REQUEST);
        let response_body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        assert_eq!(
            serde_json::from_slice::<serde_json::Value>(&response_body).unwrap(),
            json!({ "error": "backup attachment file is missing" })
        );
        let workspace_count_after: i64 = sqlx::query_scalar("SELECT count(*) FROM workspaces")
            .fetch_one(&fixture.pool)
            .await
            .unwrap();
        assert_eq!(workspace_count_after, workspace_count_before);
        assert!(!fixture.data_dir.join("files/.imports").exists());
        fixture.cleanup().await;
    }

    #[tokio::test]
    async fn imported_files_are_visible_only_after_activation_and_removed_on_rollback() {
        let data_dir =
            std::env::temp_dir().join(format!("blinkora-backup-staging-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&data_dir).unwrap();

        let rolled_back_path = {
            let mut staging = ImportFileStaging::new(data_dir.to_str().unwrap()).unwrap();
            let api_path = staging.stage(b"rollback", "rollback.txt").unwrap();
            let final_path = data_dir
                .join("files")
                .join(api_path.trim_start_matches("/api/file/"));
            assert!(!final_path.exists());
            staging.activate().unwrap();
            assert!(final_path.exists());
            final_path
        };
        assert!(!rolled_back_path.exists());

        let committed_path = {
            let mut staging = ImportFileStaging::new(data_dir.to_str().unwrap()).unwrap();
            let api_path = staging.stage(b"committed", "committed.txt").unwrap();
            let final_path = data_dir
                .join("files")
                .join(api_path.trim_start_matches("/api/file/"));
            staging.activate().unwrap();
            staging.finish();
            final_path
        };
        assert_eq!(std::fs::read(&committed_path).unwrap(), b"committed");
        let api_path = format!(
            "/api/file/{}",
            committed_path.file_name().unwrap().to_string_lossy()
        );
        assert_eq!(
            read_attachment_for_export(data_dir.to_str().unwrap(), &api_path, None)
                .await
                .unwrap(),
            b"committed"
        );

        std::fs::remove_dir_all(data_dir).unwrap();
    }
}

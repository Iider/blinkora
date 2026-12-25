use crate::trpc::ProcedureContext;
use anyhow::anyhow;
use serde_json::{json, Value};
use sqlx::{Row, SqliteConnection};
use std::collections::HashMap;

pub async fn workspace_id(ctx: &ProcedureContext) -> anyhow::Result<i32> {
    let user = ctx.user.as_ref().ok_or_else(|| anyhow!("Unauthorized"))?;
    if let Some(id) = user.workspace_id {
        return Ok(id);
    }
    if user.is_workspace_agent() {
        return Err(anyhow!("workspaceId required"));
    }
    if let Some(id) = sqlx::query_scalar::<_, i32>(
        r#"SELECT id FROM workspaces WHERE "accountId"=$1 AND "isDefault"=true"#,
    )
    .bind(user.id)
    .fetch_optional(ctx.state.pool())
    .await?
    {
        return Ok(id);
    }
    sqlx::query_scalar::<_, i32>(
        r#"SELECT id FROM workspaces WHERE "accountId"=$1 ORDER BY id ASC LIMIT 1"#,
    )
    .bind(user.id)
    .fetch_optional(ctx.state.pool())
    .await?
    .ok_or_else(|| anyhow!("workspace not found"))
}

pub fn tag_json(row: sqlx::sqlite::SqliteRow) -> Value {
    json!({
        "id": row.get::<i32, _>("id"),
        "name": row.get::<String, _>("name"),
        "icon": row.get::<String, _>("icon"),
        "parent": row.get::<i32, _>("parent"),
        "accountId": row.get::<Option<i32>, _>("accountId"),
        "workspaceId": row.get::<Option<i32>, _>("workspaceId"),
        "sortOrder": row.get::<i32, _>("sortOrder"),
        "createdAt": row.get::<chrono::DateTime<chrono::Utc>, _>("createdAt"),
        "updatedAt": row.get::<chrono::DateTime<chrono::Utc>, _>("updatedAt")
    })
}

pub fn attachment_json(row: sqlx::sqlite::SqliteRow) -> Value {
    json!({
        "id": row.get::<i32, _>("id"),
        "name": row.get::<String, _>("name"),
        "path": row.get::<String, _>("path"),
        "size": row.get::<String, _>("size"),
        "type": row.get::<String, _>("type"),
        "noteId": row.get::<Option<i32>, _>("noteId"),
        "accountId": row.get::<Option<i32>, _>("accountId"),
        "workspaceId": row.get::<Option<i32>, _>("workspaceId"),
        "sortOrder": row.get::<i32, _>("sortOrder"),
        "perfixPath": row.get::<Option<String>, _>("perfixPath"),
        "depth": row.get::<Option<i32>, _>("depth"),
        "metadata": row.get::<Option<Value>, _>("metadata"),
        "createdAt": row.get::<chrono::DateTime<chrono::Utc>, _>("createdAt"),
        "updatedAt": row.get::<chrono::DateTime<chrono::Utc>, _>("updatedAt")
    })
}

pub async fn account_brief(ctx: &ProcedureContext, account_id: i32) -> Value {
    match sqlx::query("SELECT name, nickname, image FROM accounts WHERE id=$1")
        .bind(account_id)
        .fetch_optional(ctx.state.pool())
        .await
    {
        Ok(Some(row)) => json!({
            "name": row.get::<String, _>("name"),
            "nickname": row.get::<String, _>("nickname"),
            "image": row.get::<String, _>("image")
        }),
        _ => Value::Null,
    }
}

#[derive(Default)]
struct NoteRelations {
    tags: Vec<Value>,
    attachments: Vec<Value>,
    references: Vec<Value>,
    referenced_by: Vec<Value>,
}

pub async fn note_json(
    ctx: &ProcedureContext,
    row: sqlx::sqlite::SqliteRow,
) -> anyhow::Result<Value> {
    let mut connection = ctx.state.pool().acquire().await?;
    note_json_with_connection(row, &mut connection).await
}

pub(crate) async fn note_json_with_connection(
    row: sqlx::sqlite::SqliteRow,
    connection: &mut SqliteConnection,
) -> anyhow::Result<Value> {
    let id = row.get::<i32, _>("id");
    let account_id = row.get::<Option<i32>, _>("accountId").unwrap_or_default();
    let workspace_id = row.get::<Option<i32>, _>("workspaceId").unwrap_or_default();
    let is_recycle = row.get::<bool, _>("isRecycle");
    super::notes::ensure_notes_in_workspace_with_connection(
        connection,
        &[id],
        account_id,
        workspace_id,
        is_recycle,
    )
    .await?;
    notes_json_with_connection(vec![row], connection, account_id, workspace_id)
        .await?
        .pop()
        .ok_or_else(|| anyhow!("note not found"))
}

/// The caller selects one account/workspace page in the same read transaction.
/// Load each relation once for that page, retaining the order of the note rows.
pub(super) async fn notes_json_with_connection(
    rows: Vec<sqlx::sqlite::SqliteRow>,
    connection: &mut SqliteConnection,
    account_id: i32,
    workspace_id: i32,
) -> anyhow::Result<Vec<Value>> {
    if rows.is_empty() {
        return Ok(Vec::new());
    }

    let mut relations = HashMap::with_capacity(rows.len());
    for row in &rows {
        anyhow::ensure!(
            row.get::<Option<i32>, _>("accountId") == Some(account_id)
                && row.get::<Option<i32>, _>("workspaceId") == Some(workspace_id),
            "note outside requested workspace"
        );
        relations.insert(row.get::<i32, _>("id"), NoteRelations::default());
    }
    let ids = crate::db::json_array(&relations.keys().copied().collect::<Vec<_>>());
    let tags = sqlx::query(
        r#"SELECT ttn."noteId", t.id, t.name, t.icon, t.parent, t."accountId", t."workspaceId", t."sortOrder", t."createdAt", t."updatedAt"
           FROM "tagsToNote" ttn JOIN tag t ON ttn."tagId"=t.id
           WHERE ttn."noteId" IN (SELECT value FROM json_each($1))
             AND (t."accountId" IS NULL OR t."accountId"=$2)
             AND (t."workspaceId" IS NULL OR t."workspaceId"=$3)
           ORDER BY ttn."noteId", t.parent, t."sortOrder", t.id"#,
    )
    .bind(&ids)
    .bind(account_id)
    .bind(workspace_id)
    .fetch_all(&mut *connection)
    .await?;
    for tag in tags {
        if let Some(entry) = relations.get_mut(&tag.get::<i32, _>("noteId")) {
            entry.tags.push(tag_json(tag));
        }
    }

    let attachments = sqlx::query(
        r#"SELECT id, name, path, CAST(size AS TEXT) AS size, type, "noteId", "accountId", "workspaceId", "sortOrder", "perfixPath", depth, metadata, "createdAt", "updatedAt"
           FROM attachments WHERE "noteId" IN (SELECT value FROM json_each($1))
             AND ("accountId" IS NULL OR "accountId"=$2)
             AND ("workspaceId" IS NULL OR "workspaceId"=$3)
           ORDER BY "noteId", "sortOrder", id"#,
    )
    .bind(&ids)
    .bind(account_id)
    .bind(workspace_id)
    .fetch_all(&mut *connection)
    .await?;
    for attachment in attachments {
        if let Some(entry) = relations.get_mut(&attachment.get::<i32, _>("noteId")) {
            entry.attachments.push(attachment_json(attachment));
        }
    }

    let references =
        super::notes::reference_rows(connection, &ids, account_id, workspace_id).await?;
    for row in references {
        let from = row.get::<i32, _>("fromNoteId");
        let to = row.get::<i32, _>("toNoteId");
        let reference = super::notes::reference_json(row);
        if let Some(entry) = relations.get_mut(&from) {
            entry.references.push(reference.clone());
        }
        if let Some(entry) = relations.get_mut(&to) {
            entry.referenced_by.push(reference);
        }
    }

    let account = match sqlx::query("SELECT name, nickname, image FROM accounts WHERE id=$1")
        .bind(account_id)
        .fetch_optional(&mut *connection)
        .await?
    {
        Some(account) => json!({
            "name": account.get::<String, _>("name"),
            "nickname": account.get::<String, _>("nickname"),
            "image": account.get::<String, _>("image")
        }),
        None => Value::Null,
    };
    Ok(rows
        .into_iter()
        .map(|row| {
            let id = row.get::<i32, _>("id");
            let related = relations.remove(&id).unwrap_or_default();
            note_with_relations(row, related, &account)
        })
        .collect())
}

fn note_with_relations(
    row: sqlx::sqlite::SqliteRow,
    related: NoteRelations,
    account: &Value,
) -> Value {
    let id = row.get::<i32, _>("id");
    let is_recycle = row.get::<bool, _>("isRecycle");
    let NoteRelations {
        tags,
        attachments,
        references,
        referenced_by,
    } = related;
    json!({
        "id": id,
        "type": row.get::<i32, _>("type"),
        "content": row.get::<String, _>("content"),
        "isArchived": row.get::<bool, _>("isArchived"),
        "isRecycle": is_recycle,
        "isTop": row.get::<bool, _>("isTop"),
        "isReviewed": row.get::<bool, _>("isReviewed"),
        "metadata": row.get::<Option<Value>, _>("metadata"),
        "accountId": row.get::<Option<i32>, _>("accountId"),
        "workspaceId": row.get::<Option<i32>, _>("workspaceId"),
        "sortOrder": row.get::<i32, _>("sortOrder"),
        "createdAt": row.get::<chrono::DateTime<chrono::Utc>, _>("createdAt"),
        "updatedAt": row.get::<chrono::DateTime<chrono::Utc>, _>("updatedAt"),
        "tags": tags,
        "attachments": attachments,
        "references": references,
        "referencedBy": referenced_by,
        "account": account
    })
}

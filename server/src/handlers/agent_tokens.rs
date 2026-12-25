use crate::auth::{generate_agent_token, hash_agent_token, AgentPermissions};
use crate::trpc::{ProcedureContext, ProcedureFuture, ProcedureHandler};
use anyhow::{anyhow, bail};
use chrono::{DateTime, Utc};
use futures::FutureExt;
use serde_json::{json, Value};
use sqlx::Row;
use std::collections::HashMap;

pub fn register(registry: &mut HashMap<&'static str, ProcedureHandler>) {
    registry.insert("agentTokens.list", list);
    registry.insert("agentTokens.create", create);
    registry.insert("agentTokens.update", update);
    registry.insert("agentTokens.rotate", rotate);
    registry.insert("agentTokens.revoke", revoke);
}

fn owner(ctx: &ProcedureContext) -> anyhow::Result<i32> {
    let user = ctx.user.as_ref().ok_or_else(|| anyhow!("Unauthorized"))?;
    if user.is_workspace_agent() {
        bail!("Forbidden");
    }
    Ok(user.id)
}

fn id(input: &Value, key: &str) -> anyhow::Result<i32> {
    input
        .get(key)
        .and_then(Value::as_i64)
        .and_then(|i| i32::try_from(i).ok())
        .filter(|i| *i > 0)
        .ok_or_else(|| anyhow!("invalid {key}"))
}

fn name(input: &Value) -> anyhow::Result<&str> {
    let name = input
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    if name.is_empty() || name.chars().count() > 64 || name.chars().any(char::is_control) {
        bail!("invalid token name");
    }
    Ok(name)
}

async fn tokens(ctx: &ProcedureContext, token_id: Option<i32>) -> anyhow::Result<Vec<Value>> {
    let rows = sqlx::query(
        r#"SELECT t.*,
        (SELECT json_group_array(json_object('workspaceId',w.id,'workspaceName',w.name,'access',g.access))
         FROM "agentWorkspaceGrants" g JOIN workspaces w ON w.id=g."workspaceId"
         WHERE g."tokenId"=t.id AND w."accountId"=t."accountId") AS grants
        FROM "agentAccessTokens" t WHERE t."accountId"=$1 AND ($2 IS NULL OR t.id=$2)
        ORDER BY t.id DESC"#,
    )
    .bind(owner(ctx)?)
    .bind(token_id)
    .fetch_all(ctx.state.pool())
    .await?;
    Ok(rows.into_iter().map(token_json).collect())
}

async fn result(ctx: &ProcedureContext, token_id: i32) -> anyhow::Result<Value> {
    tokens(ctx, Some(token_id))
        .await?
        .pop()
        .ok_or_else(|| anyhow!("token not found"))
}

fn list(ctx: ProcedureContext, input: Value) -> ProcedureFuture {
    async move {
        let mut items = tokens(&ctx, None).await?;
        if input.get("workspaceId").is_some() {
            let ws = id(&input, "workspaceId")?;
            items.retain(|t| {
                t["grants"]
                    .as_array()
                    .is_some_and(|g| g.iter().any(|v| v["workspaceId"] == ws))
            });
        }
        Ok(Value::Array(items))
    }
    .boxed()
}

fn create(ctx: ProcedureContext, input: Value) -> ProcedureFuture {
    async move {
        let account = owner(&ctx)?;
        let name = if input.get("name").is_some() {
            name(&input)?
        } else {
            "Agent Workspace Token"
        };
        let token = generate_agent_token();
        let mut tx = ctx.state.pool().begin().await?;
        let token_id: i32 = sqlx::query_scalar(
            r#"INSERT INTO "agentAccessTokens"
           (name,"tokenHash",token,"accountId",permissions,"expiresAt","updatedAt")
           VALUES ($1,$2,$3,$4,$5,$6,blinkora_now()) RETURNING id"#,
        )
        .bind(name)
        .bind(hash_agent_token(&token))
        .bind(token)
        .bind(account)
        .bind(AgentPermissions::default_json())
        .bind(parse_expires_at(input.get("expiresAt"))?)
        .fetch_one(&mut *tx)
        .await?;
        // Legacy clients explicitly create one read/write grant.
        if input.get("workspaceId").is_some() {
            set_access(
                &mut tx,
                account,
                token_id,
                id(&input, "workspaceId")?,
                "write",
            )
            .await?;
        }
        tx.commit().await?;
        result(&ctx, token_id).await
    }
    .boxed()
}

async fn set_access(
    db: &mut sqlx::SqliteConnection,
    account: i32,
    token_id: i32,
    ws: i32,
    access: &str,
) -> anyhow::Result<()> {
    if !matches!(access, "read" | "write" | "none") {
        bail!("invalid access");
    }
    let owned: bool = sqlx::query_scalar(
        r#"SELECT EXISTS(SELECT 1 FROM workspaces WHERE id=$1 AND "accountId"=$2)"#,
    )
    .bind(ws)
    .bind(account)
    .fetch_one(&mut *db)
    .await?;
    if !owned {
        bail!("workspace not found");
    }
    if access == "none" {
        sqlx::query(
            r#"DELETE FROM "agentWorkspaceGrants" WHERE "tokenId"=$1 AND "workspaceId"=$2"#,
        )
        .bind(token_id)
        .bind(ws)
        .execute(db)
        .await?;
    } else {
        sqlx::query(r#"INSERT INTO "agentWorkspaceGrants" ("tokenId","workspaceId",access)
            VALUES ($1,$2,$3) ON CONFLICT ("tokenId","workspaceId") DO UPDATE SET access=excluded.access"#)
            .bind(token_id).bind(ws).bind(access).execute(db).await?;
    }
    Ok(())
}

fn update(ctx: ProcedureContext, input: Value) -> ProcedureFuture {
    async move {
        let account = owner(&ctx)?;
        let token_id = id(&input, "id")?;
        let new_name = input.get("name").map(|_| name(&input)).transpose()?;
        let mut tx = ctx.state.pool().begin().await?;
        let changed = sqlx::query(
            r#"UPDATE "agentAccessTokens" SET name=COALESCE($1,name),"updatedAt"=blinkora_now()
            WHERE id=$2 AND "accountId"=$3 AND "revokedAt" IS NULL"#,
        )
        .bind(new_name)
        .bind(token_id)
        .bind(account)
        .execute(&mut *tx)
        .await?;
        if changed.rows_affected() != 1 {
            bail!("token not found");
        }
        if new_name.is_none() || input.get("workspaceId").is_some() || input.get("access").is_some()
        {
            set_access(
                &mut tx,
                account,
                token_id,
                id(&input, "workspaceId")?,
                input["access"].as_str().unwrap_or(""),
            )
            .await?;
        }
        tx.commit().await?;
        result(&ctx, token_id).await
    }
    .boxed()
}

fn rotate(ctx: ProcedureContext, input: Value) -> ProcedureFuture {
    async move {
        let token_id = id(&input, "id")?;
        let token = generate_agent_token();
        let changed = sqlx::query(
            r#"UPDATE "agentAccessTokens" SET token=$1,"tokenHash"=$2,"updatedAt"=blinkora_now()
               WHERE id=$3 AND "accountId"=$4 AND "revokedAt" IS NULL
               AND ("expiresAt" IS NULL OR "expiresAt">blinkora_now())"#,
        )
        .bind(&token)
        .bind(hash_agent_token(&token))
        .bind(token_id)
        .bind(owner(&ctx)?)
        .execute(ctx.state.pool())
        .await?;
        if changed.rows_affected() != 1 {
            bail!("token not found or expired");
        }
        result(&ctx, token_id).await
    }
    .boxed()
}

fn revoke(ctx: ProcedureContext, input: Value) -> ProcedureFuture {
    async move {
        let token_id = id(&input, "id")?;
        sqlx::query(
            r#"UPDATE "agentAccessTokens" SET token=NULL,"revokedAt"=blinkora_now(),"updatedAt"=blinkora_now()
               WHERE id=$1 AND "accountId"=$2 AND "revokedAt" IS NULL"#,
        )
        .bind(token_id)
        .bind(owner(&ctx)?)
        .execute(ctx.state.pool())
        .await?;
        result(&ctx, token_id).await
    }
    .boxed()
}

fn parse_expires_at(value: Option<&Value>) -> anyhow::Result<Option<DateTime<Utc>>> {
    let Some(value) = value
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
    else {
        return Ok(None);
    };
    Ok(Some(
        DateTime::parse_from_rfc3339(value)?.with_timezone(&Utc),
    ))
}

fn token_json(row: sqlx::sqlite::SqliteRow) -> Value {
    let grants = row.get::<Value, _>("grants");
    let single = grants
        .as_array()
        .filter(|v| v.len() == 1)
        .and_then(|v| v.first())
        .cloned()
        .unwrap_or(Value::Null);
    let mut value = json!({
        "id": row.get::<i32, _>("id"),
        "name": row.get::<String, _>("name"),
        "accountId": row.get::<i32, _>("accountId"),
        "workspaceId": single["workspaceId"],
        "workspaceName": single["workspaceName"],
        "grants": grants,
        "permissions": row.get::<Value, _>("permissions"),
        "expiresAt": row.get::<Option<DateTime<Utc>>, _>("expiresAt"),
        "revokedAt": row.get::<Option<DateTime<Utc>>, _>("revokedAt"),
        "lastUsedAt": row.get::<Option<DateTime<Utc>>, _>("lastUsedAt"),
        "createdAt": row.get::<DateTime<Utc>, _>("createdAt"),
        "updatedAt": row.get::<DateTime<Utc>, _>("updatedAt")
    });
    let stored_token = row.try_get::<Option<String>, _>("token").ok().flatten();
    if let Some(token) = stored_token {
        value["token"] = json!(token);
    }
    value
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::handlers::test_support::HandlerTestFixture;

    #[tokio::test]
    async fn new_token_has_no_grants_and_cannot_cross_accounts() {
        let f = HandlerTestFixture::new("grants").await;
        let token = create(f.ctx.clone(), json!({"name":"test"})).await.unwrap();
        assert_eq!(token["grants"], json!([]));
        let id = &token["id"];
        sqlx::raw_sql(
            r#"
            INSERT INTO accounts (id,name,password,nickname,role,"updatedAt")
                VALUES (99,'other','hash','other','user',blinkora_now());
            INSERT INTO workspaces (id,name,"accountId") VALUES (99,'other',99);
        "#,
        )
        .execute(&f.pool)
        .await
        .unwrap();
        let other = json!({"id":id,"workspaceId":99,"access":"write"});
        assert!(update(f.ctx.clone(), other.clone()).await.is_err());
        let mut foreign = f.ctx.clone();
        foreign.user.as_mut().unwrap().id = 99;
        assert!(update(foreign.clone(), other).await.is_err());
        assert!(rotate(foreign.clone(), json!({"id":id})).await.is_err());
        assert!(revoke(foreign, json!({"id":id})).await.is_err());
        let own = list(f.ctx.clone(), json!({})).await.unwrap();
        assert_eq!(own[0], token);
        f.cleanup().await;
    }
}

import {
  getDatabase,
  type TransactionStatement,
} from "../services/database";
import type {
  AuditEntityType,
  AuditEvent,
  AuditOperationContext,
} from "../types/audit";

interface AuditEventRow {
  id: string;
  project_id: string;
  entity_type: AuditEntityType;
  entity_id: string;
  parent_entity_id: string | null;
  action: string;
  entity_label: string;
  actor: string;
  reason: string;
  details_json: string;
  created_at: string;
}

function mapAuditEvent(row: AuditEventRow): AuditEvent {
  return {
    id: row.id,
    projectId: row.project_id,
    entityType: row.entity_type,
    entityId: row.entity_id,
    parentEntityId: row.parent_entity_id,
    action: row.action,
    entityLabel: row.entity_label,
    actor: row.actor,
    reason: row.reason,
    detailsJson: row.details_json,
    createdAt: row.created_at,
  };
}

async function queryAuditEvents(
  projectId: string,
  limit: number | null,
): Promise<AuditEvent[]> {
  const database = await getDatabase();
  const limitClause = limit === null ? "" : "LIMIT $2";
  const parameters = limit === null ? [projectId] : [projectId, limit];
  const rows = await database.select<AuditEventRow[]>(
    `
      SELECT
        id,
        project_id,
        entity_type,
        entity_id,
        CASE
          WHEN entity_type = 'subsystem' THEN (
            SELECT system_id
            FROM subsystems
            WHERE id = audit_events.entity_id
          )
          WHEN entity_type = 'test_item' THEN
            json_extract(details_json, '$.recordId')
          ELSE NULL
        END AS parent_entity_id,
        action,
        entity_label,
        actor,
        reason,
        details_json,
        created_at
      FROM audit_events
      WHERE project_id = $1
      ORDER BY created_at DESC, id DESC
      ${limitClause}
    `,
    parameters,
  );

  return rows.map(mapAuditEvent);
}

export async function listAuditEvents(
  projectId: string,
  limit = 12,
): Promise<AuditEvent[]> {
  const normalizedLimit = Math.max(1, Math.min(2000, Math.trunc(limit)));
  return queryAuditEvents(projectId, normalizedLimit);
}

export async function listAllAuditEvents(
  projectId: string,
): Promise<AuditEvent[]> {
  return queryAuditEvents(projectId, null);
}

// Wraps statements so the audit triggers they fire record `context`. The
// context row is shared, so it must be set and cleared inside the same
// transaction as the audited writes.
export function withAuditOperationContext(
  context: AuditOperationContext,
  statements: TransactionStatement[],
): TransactionStatement[] {
  return [
    {
      query: `
        INSERT INTO audit_operation_context (
          id,
          enabled,
          action,
          actor,
          reason
        )
        VALUES (1, 1, $1, $2, $3)
        ON CONFLICT(id) DO UPDATE SET
          enabled = 1,
          action = excluded.action,
          actor = excluded.actor,
          reason = excluded.reason
      `,
      values: [context.action, context.actor.trim(), context.reason.trim()],
    },
    ...statements,
    {
      query: `
        UPDATE audit_operation_context
        SET
          enabled = 1,
          action = '',
          actor = '',
          reason = ''
        WHERE id = 1
      `,
    },
  ];
}

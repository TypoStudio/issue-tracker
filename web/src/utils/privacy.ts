// Audit trail for downloads the browser builds itself.
//
// The activity/audit CSVs are assembled here from data the user can already page through, so there is
// no server call that stands for "the download". This is that call: run it before writing the file and
// let a rejection abort the download, so personal data never leaves without a reason on record.
// Server side: POST /manage/privacy/export-log → auditService (privacy.exported).
import { post } from '@/api/client'

/** Download scopes the server accepts. Keep in sync with SCOPES in api/src/controllers/privacyController.js. */
export type PiiExportScope = 'org_activity_csv' | 'user_audit_csv' | 'issues_xlsx' | 'crm_accounts' | 'issue_itk' | 'docs_itk' | 'issue_pdf' | 'project_itk' | 'crm_itk' | 'org_itk'

export async function logPiiExport(
  scope: PiiExportScope,
  reason: string,
  rowCount?: number,
  filters?: Record<string, unknown>,
): Promise<void> {
  await post('/manage/privacy/export-log', { scope, reason, rowCount, filters })
}

import { ItkError } from '@/utils/itkArchive'
import { ItkValidationError } from '@/utils/itkValidate'

/**
 * A local archive problem in the reader's language; anything else is the server's own message. A
 * failed import may have left something behind, and its response says what: both are added, because
 * this is the only place the person can learn there is something to clean up.
 */
export function itkErrorMessage(e: unknown, t: (key: string, vars?: Record<string, unknown>) => string): string {
  if (e instanceof ItkError) return t(`views.issueTransfer.error_${e.code}`)
  if (e instanceof ItkValidationError) return t(`views.issueTransfer.validation_${e.code}`, { detail: e.detail })
  const err = e as { message?: string; data?: { leftover?: string[]; filesRemoved?: boolean } }
  const parts = [err?.message || '']
  if (err?.data?.leftover?.length && !parts[0]!.includes(err.data.leftover[0]!)) {
    parts.push(t('views.issueTransfer.leftoverIssues', { codes: err.data.leftover.join(', ') }))
  }
  if (err?.data?.filesRemoved === false && err?.data?.leftover?.length) parts.push(t('views.issueTransfer.filesRemain'))
  return parts.filter(Boolean).join(' ')
}

export type UpdateSaveRequest = {
  failed: boolean
  saves: Promise<void>[]
  signal: AbortSignal
}

export function isUpdateSaveRequest(
  value: unknown,
): value is UpdateSaveRequest {
  return (
    !!value &&
    typeof value === 'object' &&
    'saves' in value &&
    Array.isArray(value.saves) &&
    'signal' in value &&
    value.signal instanceof AbortSignal
  )
}

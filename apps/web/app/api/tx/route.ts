import { errorResponse, json } from '@/lib/http'
import { clientKey, rateLimit } from '@/lib/rate-limit'
import { findRecordTx, RECORD_EVENTS, type RecordEventKind } from '@/lib/reads'

/** Find the transaction that wrote a record: /api/tx?kind=attestation-issued&id=3&block=123 */
export async function GET(req: Request) {
  const u = new URL(req.url)
  const kind = u.searchParams.get('kind') as RecordEventKind | null
  const id = u.searchParams.get('id')
  const block = u.searchParams.get('block')
  if (!kind || !Object.hasOwn(RECORD_EVENTS, kind) || !id || !/^[1-9]\d{0,77}$/.test(id) || !block || !/^[1-9]\d{0,19}$/.test(block)) {
    return json({ error: 'Invalid query' }, { status: 400 })
  }
  const recordId = BigInt(id)
  const blockNumber = BigInt(block)
  if (recordId >= 2n ** 256n || blockNumber >= 2n ** 64n) {
    return json({ error: 'Invalid query' }, { status: 400 })
  }
  if (!rateLimit(`tx:${clientKey(req)}`, 120, 120)) {
    return json({ error: 'Too many requests' }, { status: 429 })
  }
  try {
    const hash = await findRecordTx(kind, recordId, blockNumber)
    return json({ hash }, { headers: hash ? { 'cache-control': 'public, max-age=86400, immutable' } : {} })
  } catch (e) {
    return errorResponse(e)
  }
}

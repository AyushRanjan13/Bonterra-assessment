import { openDatabase } from '../../dist/db/connection.js';
import { resolveCallerContext } from '../../dist/domain/auth.js';
import { AppError } from '../../dist/domain/errors.js';
import { approveAssistanceRequest, recordPayment } from '../../dist/domain/service.js';

const [, , action, dbPath, staffId, requestId] = process.argv;

if (!action || !dbPath || !staffId || !requestId) {
  console.log(JSON.stringify({ ok: false, code: 'BAD_ARGS' }));
  process.exit(2);
}

const db = openDatabase(dbPath);
try {
  const caller = resolveCallerContext(db, staffId);
  if (action === 'approve') {
    const res = approveAssistanceRequest(db, caller, { request_id: requestId });
    console.log(JSON.stringify({ ok: true, status: res.request.status, committed_cents: res.fund.committed_cents }));
  } else if (action === 'pay') {
    const res = recordPayment(db, caller, { request_id: requestId });
    console.log(JSON.stringify({ ok: true, status: res.request.status, payment_reference: res.request.payment_reference }));
  } else {
    console.log(JSON.stringify({ ok: false, code: 'UNKNOWN_ACTION' }));
    process.exit(2);
  }
} catch (err) {
  if (err instanceof AppError) {
    console.log(JSON.stringify({ ok: false, code: err.code, message: err.message }));
  } else {
    console.log(JSON.stringify({ ok: false, code: 'UNEXPECTED', message: String(err) }));
  }
} finally {
  db.close();
}

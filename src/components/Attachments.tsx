import { UploadForm } from './UploadForm';
import { formatIst } from '@/lib/time';
const KIND_LABEL: Record<string, string> = { kyc: 'KYC document', kyc_pan: 'PAN card', kyc_gst: 'GST certificate', vehicle_rc: 'RC', vehicle_insurance: 'Insurance', vehicle_permit: 'Permit', vehicle_fitness: 'Fitness certificate', vehicle_document: 'Vehicle document', bank_proof: 'Bank proof', contract: 'Agreement', odometer: 'Odometer photo', pod: 'POD', import_source: 'Import file', other: 'Other' };
export function Attachments({ ownerType, ownerId, items, kinds, canUpload }: { ownerType: string; ownerId: string; items: any[]; kinds: { value: string; label: string }[]; canUpload: boolean }) {
  return (
    <div className="card"><h3 style={{ marginTop: 0 }}>Proof and documents (private)</h3>
      {items.length ? <table className="cardrows"><thead><tr><th>File</th><th>Kind</th><th>Size</th><th>SHA-256</th><th>Uploaded</th></tr></thead><tbody>
        {items.map((a) => <tr key={a.id}><td><a href={`/api/attachments/${a.id}`}>{a.original_name}</a></td><td>{KIND_LABEL[a.kind] ?? a.kind}</td><td>{Math.ceil(Number(a.size_bytes) / 1024)} KB</td><td title={a.sha256}>{String(a.sha256).slice(0, 12)}…</td><td>{formatIst(a.captured_at)}</td></tr>)}</tbody></table> : <p className="muted">No files yet.</p>}
      {canUpload ? (
        <UploadForm ownerType={ownerType} ownerId={ownerId} kinds={kinds} />) : <p className="muted">You can view files but your role cannot upload them here.</p>}
    </div>);
}

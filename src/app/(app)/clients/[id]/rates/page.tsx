import { redirect } from 'next/navigation';

/** Rates live on the client record now; old links land there. */
export default async function ClientRates({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string>> }) {
  const { id } = await params; const sp = await searchParams;
  redirect(`/masters/client/${id}?${sp.new ? 'saved=1&' : ''}#rates`);
}

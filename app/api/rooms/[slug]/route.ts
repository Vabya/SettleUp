import { NextRequest, NextResponse } from 'next/server';
import { getSessionSnapshotBySlug } from '@/lib/db/repository';
import { checkRateLimit } from '@/lib/rateLimit';

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ slug: string }> }
) {
  const { slug } = await params;
  const ip = req.headers.get('x-forwarded-for') || 'local';
  const rl = checkRateLimit(`room:${slug}:${ip}`, 180, 60 * 1000);
  if (!rl.allowed) {
    return NextResponse.json({ error: 'Too many requests' }, { status: 429 });
  }

  try {
    const snapshot = await getSessionSnapshotBySlug(slug);
    if (!snapshot) {
      return NextResponse.json({ error: 'Room not found' }, { status: 404 });
    }
    return NextResponse.json({ snapshot });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Temporary network error' },
      { status: 503 }
    );
  }
}

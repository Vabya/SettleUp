import { NextRequest, NextResponse } from 'next/server';
import { undoLastOperation } from '@/lib/ai/executor';
import { getSessionSnapshotById, verifyHostToken } from '@/lib/db/repository';

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const hostToken = req.headers.get('x-host-token');
  const isHost = await verifyHostToken(id, hostToken);
  if (!isHost) {
    return NextResponse.json({ error: 'Unauthorized host token' }, { status: 401 });
  }

  const undone = await undoLastOperation(id);
  const snapshot = await getSessionSnapshotById(id);
  return NextResponse.json({ undone, snapshot });
}

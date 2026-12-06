import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { applyResolvedActions } from '@/lib/ai/executor';
import type { ResolvedActionPayload } from '@/lib/ai/resolver';
import { getSessionSnapshotById, verifyHostToken } from '@/lib/db/repository';

const ApplySchema = z.object({
  sessionId: z.string().uuid(),
  actions: z.array(z.any()).min(1),
});

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const { sessionId, actions } = ApplySchema.parse(body);

    const hostToken = req.headers.get('x-host-token');
    const isHost = await verifyHostToken(sessionId, hostToken);
    if (!isHost) {
      return NextResponse.json({ error: 'Unauthorized host token' }, { status: 401 });
    }

    await applyResolvedActions(
      sessionId,
      actions as ResolvedActionPayload[],
      'text'
    );
    const snapshot = await getSessionSnapshotById(sessionId);
    return NextResponse.json({ snapshot });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Apply failed' },
      { status: 400 }
    );
  }
}

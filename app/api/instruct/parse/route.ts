import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { parseInstructionToOps, tryFastLocalParse } from '@/lib/ai/gemini';
import { resolveOpsToPreview } from '@/lib/ai/resolver';
import { getSessionSnapshotById, verifyHostToken } from '@/lib/db/repository';
import { checkRateLimit } from '@/lib/rateLimit';

export const maxDuration = 30;

const ParseSchema = z.object({
  sessionId: z.string().uuid(),
  instruction: z.string().min(1).max(1500),
});

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const { sessionId, instruction } = ParseSchema.parse(body);

    const rl = checkRateLimit(`parse:${sessionId}`, 60, 60 * 60 * 1000);
    if (!rl.allowed) {
      return NextResponse.json(
        { error: 'Parse rate limit exceeded for this session.' },
        { status: 429 }
      );
    }

    const hostToken = req.headers.get('x-host-token');
    const isHost = await verifyHostToken(sessionId, hostToken);
    if (!isHost) {
      return NextResponse.json({ error: 'Unauthorized host token' }, { status: 401 });
    }

    const snapshot = await getSessionSnapshotById(sessionId);
    if (!snapshot) {
      return NextResponse.json({ error: 'Session not found' }, { status: 404 });
    }

    const fastLocal = tryFastLocalParse(instruction, snapshot);
    if (fastLocal) {
      return NextResponse.json(fastLocal);
    }

    const { ops, mode } = await parseInstructionToOps({
      instruction,
      items: snapshot.items,
      participants: snapshot.participants,
      rules: snapshot.rules,
    });

    const preview = resolveOpsToPreview(ops, snapshot, instruction);
    return NextResponse.json({ mode, ops, preview });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Parse failed' },
      { status: 400 }
    );
  }
}

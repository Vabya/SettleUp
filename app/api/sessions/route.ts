import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { createSession } from '@/lib/db/repository';
import { checkRateLimit } from '@/lib/rateLimit';

const CreateSessionSchema = z.object({
  id: z.string().uuid().optional(),
  hostToken: z.string().min(12).optional(),
  title: z.string().max(120).optional(),
  status: z.enum(['preorder', 'open']).optional(),
  hostName: z.string().max(60).optional(),
  upiId: z.string().max(100).optional(),
  participantNames: z.array(z.string().max(60)).max(30).optional(),
});

export async function POST(req: NextRequest) {
  try {
    const ip = req.headers.get('x-forwarded-for') || 'local';
    const rl = checkRateLimit(`create_session:${ip}`, 30, 60 * 60 * 1000);
    if (!rl.allowed) {
      return NextResponse.json(
        { error: 'Too many bills created from this connection. Please wait a bit.' },
        { status: 429 }
      );
    }

    const body = await req.json();
    const parsed = CreateSessionSchema.parse(body);
    const created = await createSession(parsed);
    return NextResponse.json(created, { status: 201 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Invalid request' },
      { status: 400 }
    );
  }
}

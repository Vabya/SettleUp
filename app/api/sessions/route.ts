import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { createSession } from '@/lib/db/repository';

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

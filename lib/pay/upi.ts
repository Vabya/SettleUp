import QRCode from 'qrcode';
import { formatPaise } from '@/lib/split/allocate';

export interface UpiLinkParams {
  vpa: string;
  payeeName: string;
  amountPaise: number;
  note: string;
}

export function buildUpiDeepLink(params: UpiLinkParams): string {
  const rupees = (params.amountPaise / 100).toFixed(2);
  const query = new URLSearchParams({
    pa: params.vpa.trim(),
    pn: params.payeeName.trim(),
    am: rupees,
    cu: 'INR',
    tn: params.note.trim(),
  });
  return `upi://pay?${query.toString()}`;
}

export async function generateUpiQrDataUrl(upiUri: string): Promise<string> {
  return QRCode.toDataURL(upiUri, {
    width: 240,
    margin: 2,
    color: {
      dark: '#0f172a',
      light: '#ffffff',
    },
  });
}

export function buildUpiReminderText(input: {
  personName: string;
  amountPaise: number;
  title: string;
  vpa?: string | null;
  roomUrl?: string;
}): string {
  const amt = formatPaise(input.amountPaise);
  const vpaPart = input.vpa ? ` to ${input.vpa}` : '';
  const linkPart = input.roomUrl ? `\n${input.roomUrl}` : '';
  return `Hey ${input.personName}, ${amt} pending for ${input.title}${vpaPart} 🙏${linkPart}`;
}

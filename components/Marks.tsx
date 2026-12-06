import type { SVGProps } from 'react';

type IconProps = SVGProps<SVGSVGElement>;

export function ArrowLeftMark(props: IconProps) {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true" {...props}>
      <path d="M10 3.5L5.5 8L10 12.5" strokeLinecap="square" />
    </svg>
  );
}

export function ArrowRightMark(props: IconProps) {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true" {...props}>
      <path d="M6 3.5L10.5 8L6 12.5" strokeLinecap="square" />
    </svg>
  );
}

export function CameraMark(props: IconProps) {
  return (
    <svg viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true" {...props}>
      <path d="M2.5 6.5C2.5 5.67 3.17 5 4 5H5.8L6.8 3.5H11.2L12.2 5H14C14.83 5 15.5 5.67 15.5 6.5V13.5C15.5 14.33 14.83 15 14 15H4C3.17 15 2.5 14.33 2.5 13.5V6.5Z" />
      <circle cx="9" cy="10" r="2.5" />
    </svg>
  );
}

export function CloseMark(props: IconProps) {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true" {...props}>
      <path d="M4 4L12 12M12 4L4 12" strokeLinecap="square" />
    </svg>
  );
}

export function CheckMark(props: IconProps) {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.75" aria-hidden="true" {...props}>
      <path d="M3.2 8.4L6.4 11.6L12.8 4.8" strokeLinecap="square" />
    </svg>
  );
}

export function ChevronMark({ up = false, ...props }: IconProps & { up?: boolean }) {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true" {...props}>
      <path d={up ? 'M4 10L8 6L12 10' : 'M4 6L8 10L12 6'} strokeLinecap="square" />
    </svg>
  );
}

export function ZoomMark({ out = false, ...props }: IconProps & { out?: boolean }) {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true" {...props}>
      <circle cx="7" cy="7" r="4.5" />
      <path d="M10.5 10.5L14 14" strokeLinecap="square" />
      <path d={out ? 'M5 7H9' : 'M5 7H9M7 5V9'} strokeLinecap="square" />
    </svg>
  );
}

export function TrashMark(props: IconProps) {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true" {...props}>
      <path d="M3 4.5H13M6 4.5V3H10V4.5M5 4.5L5.5 13H10.5L11 4.5" strokeLinecap="square" />
    </svg>
  );
}

export function QrMark(props: IconProps) {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true" {...props}>
      <rect x="2.5" y="2.5" width="4.5" height="4.5" />
      <rect x="9" y="2.5" width="4.5" height="4.5" />
      <rect x="2.5" y="9" width="4.5" height="4.5" />
      <path d="M9.5 9.5H11.5V11.5M13.5 9.5V13.5H9.5" strokeLinecap="square" />
    </svg>
  );
}

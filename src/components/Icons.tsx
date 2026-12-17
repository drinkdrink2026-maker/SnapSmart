import React from "react";

type P = { size?: number; strokeWidth?: number; className?: string; style?: React.CSSProperties };

const S = ({ size = 18, strokeWidth = 1.7, children, ...rest }: P & { children: React.ReactNode }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={strokeWidth}
    strokeLinecap="round"
    strokeLinejoin="round"
    {...rest}
  >
    {children}
  </svg>
);

export const IcCursor = (p: P) => (
  <S {...p}>
    <path d="M5.5 3.5 18 11.2l-5.4 1.4-2.2 5.2z" fill="currentColor" stroke="none" />
  </S>
);

export const IcRect = (p: P) => (
  <S {...p}>
    <rect x="3.5" y="5.5" width="17" height="13" rx="2.2" />
  </S>
);

export const IcArrow = (p: P) => (
  <S {...p}>
    <path d="M6 18 18 6" />
    <path d="M11 6h7v7" />
  </S>
);

export const IcText = (p: P) => (
  <S {...p}>
    <path d="M5 6.5V5h14v1.5" />
    <path d="M12 5v14" />
    <path d="M9 19h6" />
  </S>
);

export const IcPen = (p: P) => (
  <S {...p}>
    <path d="M4 20c1.2-3.2 1.4-5.6 3.2-7.4 1.9-1.9 3.6-1 5.3-2.7 1.7-1.7 2.9-4.3 4.4-5.8 1.3-1.3 2.7-1.2 3.4-.5.7.7.8 2.1-.5 3.4-1.5 1.5-4.1 2.7-5.8 4.4-1.7 1.7-.8 3.4-2.7 5.3C9.5 18.5 7.2 18.8 4 20z" />
  </S>
);

export const IcShape = (p: P) => (
  <S {...p}>
    <path d="M12 3.6c2.1 0 3.1 2 5.1 2.4 2 .4 3.4 1.4 3.3 3.4-.1 2-1.7 3-1.9 5-.2 2-1.2 3.6-3.3 3.8-2 .2-3.2-1.2-5.2-1.2s-3.2 1.4-5.2 1.2c-2-.2-3.1-1.8-3.3-3.8-.2-2-1.8-3-1.9-5C-.5 8 1 7 3 6.6c2-.4 2.9-3 9-3z" />
  </S>
);

export const IcHighlight = (p: P) => (
  <S {...p}>
    <path d="M14.5 3.5 20.5 9.5 11 19H5v-6z" />
    <path d="M4 22h16" />
  </S>
);

export const IcUndo = (p: P) => (
  <S {...p}>
    <path d="M9 7 4.5 11.5 9 16" />
    <path d="M4.5 11.5H14a5.5 5.5 0 0 1 0 11h-1.5" />
  </S>
);

export const IcRedo = (p: P) => (
  <S {...p}>
    <path d="M15 7l4.5 4.5L15 16" />
    <path d="M19.5 11.5H10a5.5 5.5 0 0 0 0 11h1.5" />
  </S>
);

export const IcCopy = (p: P) => (
  <S {...p}>
    <rect x="8.5" y="8.5" width="11" height="12" rx="2.2" />
    <path d="M15.5 5.5H6.8A2.3 2.3 0 0 0 4.5 7.8v9" />
  </S>
);

export const IcSparkles = (p: P) => (
  <S {...p}>
    <path d="M12 3.2l1.5 4.1 4.1 1.5-4.1 1.5L12 14.4l-1.5-4.1L6.4 8.8l4.1-1.5z" fill="currentColor" stroke="none" />
    <path d="M18.4 15.2l.7 1.9 1.9.7-1.9.7-.7 1.9-.7-1.9-1.9-.7 1.9-.7z" fill="currentColor" stroke="none" />
    <path d="M5.6 14.4l.55 1.5 1.5.55-1.5.55-.55 1.5-.55-1.5-1.5-.55 1.5-.55z" fill="currentColor" stroke="none" />
  </S>
);

export const IcClose = (p: P) => (
  <S {...p}>
    <path d="M6.5 6.5l11 11M17.5 6.5l-11 11" />
  </S>
);

export const IcHome = (p: P) => (
  <S {...p}>
    <path d="M4 10.5 12 4l8 6.5V19a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 19z" />
    <path d="M9.5 20.5v-6h5v6" />
  </S>
);

export const IcHistory = (p: P) => (
  <S {...p}>
    <circle cx="12" cy="12" r="8.2" />
    <path d="M12 7.6V12l3 1.8" />
  </S>
);

export const IcTools = (p: P) => (
  <S {...p}>
    <path d="M14.7 6.3a3.6 3.6 0 0 0 4.8 4.8l-8.1 8.1a2 2 0 0 1-2.8 0l-2-2a2 2 0 0 1 0-2.8z" />
    <path d="M17.5 3.5l3 3" />
  </S>
);

export const IcSettings = (p: P) => (
  <S {...p}>
    <circle cx="12" cy="12" r="2.9" />
    <path d="M19.4 14.4a1.6 1.6 0 0 0 .3 1.8l.1.1a1.9 1.9 0 1 1-2.7 2.7l-.1-.1a1.6 1.6 0 0 0-2.7 1.1v.2a1.9 1.9 0 1 1-3.8 0v-.1a1.6 1.6 0 0 0-2.8-1.1l-.1.1a1.9 1.9 0 1 1-2.7-2.7l.1-.1a1.6 1.6 0 0 0-1.1-2.7h-.2a1.9 1.9 0 1 1 0-3.8h.1a1.6 1.6 0 0 0 1.1-2.8l-.1-.1a1.9 1.9 0 1 1 2.7-2.7l.1.1a1.6 1.6 0 0 0 1.8.3h.1a1.6 1.6 0 0 0 1-1.5v-.2a1.9 1.9 0 1 1 3.8 0v.1a1.6 1.6 0 0 0 2.7 1.1l.1-.1a1.9 1.9 0 1 1 2.7 2.7l-.1.1a1.6 1.6 0 0 0 1.1 2.7h.2a1.9 1.9 0 1 1 0 3.8h-.1a1.6 1.6 0 0 0-1.5 1z" />
  </S>
);

export const IcRegion = (p: P) => (
  <S {...p}>
    <path d="M4 8.5V6.2A2.2 2.2 0 0 1 6.2 4h2.3M15.5 4h2.3A2.2 2.2 0 0 1 20 6.2v2.3M20 15.5v2.3a2.2 2.2 0 0 1-2.2 2.2h-2.3M8.5 20H6.2A2.2 2.2 0 0 1 4 17.8v-2.3" />
  </S>
);

export const IcWindow = (p: P) => (
  <S {...p}>
    <rect x="3.6" y="5" width="16.8" height="14" rx="2.4" />
    <path d="M3.6 9.4h16.8" />
  </S>
);

export const IcScreen = (p: P) => (
  <S {...p}>
    <rect x="2.8" y="4.6" width="18.4" height="12.6" rx="2.2" />
    <path d="M8.5 20.4h7M12 17.2v3.2" />
  </S>
);

export const IcScroll = (p: P) => (
  <S {...p}>
    <rect x="6.4" y="3" width="11.2" height="18" rx="5.6" />
    <path d="M12 7.4v3.4" />
  </S>
);

export const IcChevron = (p: P) => (
  <S {...p}>
    <path d="M6.5 9.5 12 15l5.5-5.5" />
  </S>
);

export const IcClock = (p: P) => (
  <S {...p}>
    <circle cx="12" cy="12" r="8.2" />
    <path d="M12 7.6V12l3.2 1.9" />
  </S>
);

export const IcTrash = (p: P) => (
  <S {...p}>
    <path d="M4.8 7h14.4M9.6 7V5.2A1.2 1.2 0 0 1 10.8 4h2.4a1.2 1.2 0 0 1 1.2 1.2V7" />
    <path d="M6.6 7l.9 11.6A1.8 1.8 0 0 0 9.3 20.4h5.4a1.8 1.8 0 0 0 1.8-1.8L17.4 7" />
  </S>
);

export const IcDownload = (p: P) => (
  <S {...p}>
    <path d="M12 4v10.5M8 11l4 4 4-4" />
    <path d="M4.8 17.4v1.4A1.6 1.6 0 0 0 6.4 20.4h11.2a1.6 1.6 0 0 0 1.6-1.6v-1.4" />
  </S>
);

export const IcEdit = (p: P) => (
  <S {...p}>
    <path d="M15.6 4.6l3.8 3.8L9 18.8l-4.6.8.8-4.6z" />
  </S>
);

export const IcCheck = (p: P) => (
  <S {...p}>
    <path d="M4.8 12.6l4.6 4.6 9.8-10.4" />
  </S>
);

export const IcWand = (p: P) => (
  <S {...p}>
    <path d="M4.5 19.5 15 9" />
    <path d="M16.8 3.2l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z" fill="currentColor" stroke="none" />
    <path d="M19.4 13.4l.5 1.4 1.4.5-1.4.5-.5 1.4-.5-1.4-1.4-.5 1.4-.5z" fill="currentColor" stroke="none" />
  </S>
);

export const IcTextScan = (p: P) => (
  <S {...p}>
    <path d="M8.5 4.5h-2A2 2 0 0 0 4.5 6.5v2M15.5 4.5h2a2 2 0 0 1 2 2v2M19.5 15.5v2a2 2 0 0 1-2 2h-2M8.5 19.5h-2a2 2 0 0 1-2-2v-2" />
    <path d="M9.6 9h4.8M12 9v6M10.4 15h3.2" />
  </S>
);

export const IcLayers = (p: P) => (
  <S {...p}>
    <path d="M12 3.6 3.6 8l8.4 4.4L20.4 8z" />
    <path d="M3.6 12.4 12 16.8l8.4-4.4" />
    <path d="M3.6 16.6 12 21l8.4-4.4" />
  </S>
);

export const IcTranslate = (p: P) => (
  <S {...p}>
    <path d="M3.5 6.2h8.4M7.7 4.2v2M9.9 6.2c0 4-2.6 6.8-6.4 8.2" />
    <path d="M5.2 10.4c1.3 2.4 3.2 3.7 5.6 4.4" />
    <path d="M12.6 20l3.7-9 3.7 9M14 17.2h4.6" />
  </S>
);

export const IcSend = (p: P) => (
  <S {...p}>
    <path d="M4.5 12 20 5l-6.4 14.2-2.4-6.2z" fill="currentColor" stroke="none" />
  </S>
);

export const IcLasso = (p: P) => (
  <S {...p}>
    <path d="M12 4.2c4.4 0 8 2.5 8 5.6 0 2.4-1.9 4.4-4.7 5.2" />
    <path d="M15.3 15c-1 .2-2.1.3-3.3.3-4.4 0-8-2.5-8-5.6 0-2.2 1.6-4.1 4-5" />
    <path d="M8.4 15.4c-1.6 1.3-2.4 2.9-1.9 4 .5 1.1 2.2 1.3 3.4.4" />
    <circle cx="10.6" cy="20.2" r="1.5" />
  </S>
);

export const IcPolygon = (p: P) => (
  <S {...p}>
    <path d="M12 3.6 19.6 8v8L12 20.4 4.4 16V8z" />
    <circle cx="12" cy="3.6" r="1.3" fill="currentColor" stroke="none" />
    <circle cx="19.6" cy="8" r="1.3" fill="currentColor" stroke="none" />
    <circle cx="19.6" cy="16" r="1.3" fill="currentColor" stroke="none" />
    <circle cx="12" cy="20.4" r="1.3" fill="currentColor" stroke="none" />
    <circle cx="4.4" cy="16" r="1.3" fill="currentColor" stroke="none" />
    <circle cx="4.4" cy="8" r="1.3" fill="currentColor" stroke="none" />
  </S>
);

export const IcImage = (p: P) => (
  <S {...p}>
    <rect x="3.5" y="5" width="17" height="14" rx="2.4" />
    <circle cx="8.8" cy="10" r="1.5" />
    <path d="M4 17l4.6-4.4 3.4 3.2 3-2.6L20 17" />
  </S>
);

export const IcPlus = (p: P) => (
  <S {...p}>
    <path d="M12 5.5v13M5.5 12h13" />
  </S>
);

export const IcRefresh = (p: P) => (
  <S {...p}>
    <path d="M20 12a8 8 0 1 1-2.6-5.9" />
    <path d="M20 4v4.4h-4.4" />
  </S>
);

export const IcLoader = (p: P) => (
  <S {...p} className={"spin " + (p.className || "")}>
    <path d="M12 3.5a8.5 8.5 0 1 0 8.5 8.5" />
  </S>
);

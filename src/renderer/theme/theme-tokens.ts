/**
 * theme-tokens.ts — 4 테마 토큰 TS 정식본.
 *
 * 자동 생성 — 직접 편집 금지. tools/theme/theme-source.json 를
 * 수정한 뒤 `npm run theme:build` 를 다시 돌릴 것.
 */

export type ThemeKey = 'tactical' | 'retro';
export type ThemeMode = 'light' | 'dark';
export type ThemeComboKey =
  | 'tactical-light' | 'tactical-dark'
  | 'retro-light' | 'retro-dark';

export type AvatarShape = 'circle' | 'hexagon' | 'status';
export type CardTitleStyle = 'bar' | 'ascii';
export type ApprovalBodyStyle = 'plain' | 'quote';
export type MiniBtnStyle = 'notched' | 'text';
export type MessengerHeaderPolicy = 'stacked' | 'mono-prefix';
export type BadgeRadius = 'square';
/** Message layout: chat bubbles (tactical) or a PC-통신 style log (retro). */
export type MessageLayout = 'bubbles' | 'log';
/** Exactly 4 AI name colors, also exposed as `--color-name-1..4`. */
export type NamePalette = readonly [string, string, string, string];

export interface ThemeToken {
  themeKey: ThemeKey;
  mode: ThemeMode;
  font: string;
  displayFont: string;
  monoFont: string;
  bgCanvas: string;
  bgElev: string;
  bgSunk: string;
  fg: string;
  fgMuted: string;
  fgSubtle: string;
  border: string;
  borderSoft: string;
  brand: string;
  brandDeep: string;
  brandFg: string;
  accent: string;
  success: string;
  warning: string;
  danger: string;
  /** Accent color for small text: >= 4.5:1 on every surface (QA Medium-2). */
  brandText: string;
  /** Danger color for small text: >= 4.5:1 on every surface. */
  dangerText: string;
  /** Theme avatar shape. `'circle'` is never a theme value — only an explicit component override. */
  avatarShape: Exclude<AvatarShape, 'circle'>;
  useLineIcons: boolean;
  railBg: string;
  railExtra: Record<string, string>;
  logoBg: string;
  logoFg: string;
  logoShadow: string;
  iconFg: string;
  iconActiveBg: string;
  iconActiveFg: string;
  iconActiveShadow: string;
  badgeBg: string;
  badgeFg: string;
  unreadBg: string;
  unreadFg: string;
  projectBg: string;
  itemActiveBg: string;
  itemActiveFg: string;
  topBarBg: string;
  topBarBorder: string;
  heroBg: string;
  heroBorder: string;
  heroValue: string;
  heroLabel: string;
  panelBg: string;
  panelHeaderBg: string;
  panelBorder: string;
  panelShadow: string;
  panelRadius: number;
  panelClip: string;
  insightBg: string;
  insightColor: string;
  insightBorder: string;
  actionPrimaryBg: string;
  actionPrimaryFg: string;
  actionSecondaryBg: string;
  actionSecondaryFg: string;
  actionSecondaryBorder: string;
  cardTitleStyle: CardTitleStyle;
  approvalBodyStyle: ApprovalBodyStyle;
  miniBtnStyle: MiniBtnStyle;
  gaugeGlow: number;
  messengerHeaderPolicy: MessengerHeaderPolicy;
  badgeRadius: BadgeRadius;
  messageLayout: MessageLayout;
  /** Text shown before a screen title (retro `'> '`, tactical none). */
  titlePrefix: string;
  /** Pixels added to every step of the type scale (retro -1: its mono fonts draw larger at the same size). */
  typeScaleOffset: number;
  bubbleMineBg: string;
  bubbleMineFg: string;
  bubbleMineBorder: string;
  bubbleOtherBg: string;
  bubbleOtherBorder: string;
  bubbleMineClip: string;
  bubbleOtherClip: string;
  avatarClip: string;
  controlClip: string;
  whisperFg: string;
  whisperBorder: string;
  whisperBg: string;
  noticeBg: string;
  noticeFg: string;
  narrationBg: string;
  narrationFg: string;
  narrationFontStyle: 'normal' | 'italic';
  namePalette: NamePalette;
  namePaletteFg: string;
  logMark: string;
  screenOverlay: string;
}

export const FONTS = {
  body: "'IBM Plex Sans KR', 'IBM Plex Sans', sans-serif",
  display: "'Space Grotesk', 'IBM Plex Sans KR', sans-serif",
  mono: "'JetBrains Mono', 'Nanum Gothic Coding', monospace",
} as const;

export const THEMES: Record<ThemeComboKey, ThemeToken> = {
  'tactical-light': {
    themeKey: "tactical",
    mode: "light",
    font: "'IBM Plex Sans KR', 'IBM Plex Sans', sans-serif",
    displayFont: "'Space Grotesk', 'IBM Plex Sans KR', sans-serif",
    monoFont: "'JetBrains Mono', 'Nanum Gothic Coding', monospace",
    bgCanvas: "#eef2f8",
    bgElev: "#ffffff",
    bgSunk: "#f3f6fa",
    fg: "#0e1e33",
    fgMuted: "#546c8a",
    fgSubtle: "#8ba0bd",
    border: "#c6d3e3",
    borderSoft: "#dde5ef",
    brand: "#0072ad",
    brandDeep: "#006596",
    brandFg: "#ffffff",
    accent: "#0ea5c4",
    success: "#2e9968",
    warning: "#c77b1a",
    danger: "#d4456e",
    brandText: "#006aa1",
    dangerText: "#b8325a",
    avatarShape: "hexagon",
    useLineIcons: true,
    railBg: "#e4ebf3",
    railExtra: {
  "borderRight": "1px solid #c6d3e3"
  },
    logoBg: "#ffffff",
    logoFg: "#0084c7",
    logoShadow: "inset 0 0 0 1px #0084c7, 0 1px 3px rgba(14,30,51,0.06)",
    iconFg: "#7d90ac",
    iconActiveBg: "#ffffff",
    iconActiveFg: "#0084c7",
    iconActiveShadow: "inset 0 0 0 1px rgba(0,132,199,0.4), 0 1px 3px rgba(14,30,51,0.06)",
    badgeBg: "#d4456e",
    badgeFg: "#fff",
    unreadBg: "#0072ad",
    unreadFg: "#fff",
    projectBg: "#f3f6fa",
    itemActiveBg: "#e1eef7",
    itemActiveFg: "#0e1e33",
    topBarBg: "#ffffff",
    topBarBorder: "#c6d3e3",
    heroBg: "linear-gradient(135deg, #ffffff 0%, #eaf2fa 100%)",
    heroBorder: "#bcd0e3",
    heroValue: "#0e1e33",
    heroLabel: "#546c8a",
    panelBg: "#ffffff",
    panelHeaderBg: "#f3f6fa",
    panelBorder: "#c6d3e3",
    panelShadow: "0 1px 3px rgba(14,30,51,0.04)",
    panelRadius: 0,
    panelClip: "polygon(0 0, calc(100% - 10px) 0, 100% 10px, 100% 100%, 10px 100%, 0 calc(100% - 10px))",
    insightBg: "#f3f6fa",
    insightColor: "#546c8a",
    insightBorder: "#c6d3e3",
    actionPrimaryBg: "#0072ad",
    actionPrimaryFg: "#fff",
    actionSecondaryBg: "#ffffff",
    actionSecondaryFg: "#0084c7",
    actionSecondaryBorder: "#bcd0e3",
    cardTitleStyle: "bar",
    approvalBodyStyle: "plain",
    miniBtnStyle: "notched",
    gaugeGlow: 0.4,
    messengerHeaderPolicy: "stacked",
    badgeRadius: "square",
    messageLayout: "bubbles",
    titlePrefix: "",
    typeScaleOffset: 0,
    bubbleMineBg: "#0072ad",
    bubbleMineFg: "#ffffff",
    bubbleMineBorder: "#0072ad",
    bubbleOtherBg: "#ffffff",
    bubbleOtherBorder: "#c6d3e3",
    bubbleMineClip: "polygon(0 0, calc(100% - 10px) 0, 100% 10px, 100% 100%, 0 100%)",
    bubbleOtherClip: "polygon(10px 0, 100% 0, 100% 100%, 0 100%, 0 10px)",
    avatarClip: "polygon(25% 0, 75% 0, 100% 50%, 75% 100%, 25% 100%, 0 50%)",
    controlClip: "polygon(0 0, calc(100% - 8px) 0, 100% 8px, 100% 100%, 8px 100%, 0 calc(100% - 8px))",
    whisperFg: "#0b6a80",
    whisperBorder: "#0e7f99",
    whisperBg: "#f3f8fc",
    noticeBg: "#e4ebf3",
    noticeFg: "#4f6784",
    narrationBg: "#e4ebf3",
    narrationFg: "#2c4a6b",
    narrationFontStyle: "italic",
    namePalette: ["#0072ad", "#1e7853", "#985a0c", "#c23a62"],
    namePaletteFg: "#ffffff",
    logMark: "#546c8a",
    screenOverlay: "none",
  },
  'tactical-dark': {
    themeKey: "tactical",
    mode: "dark",
    font: "'IBM Plex Sans KR', 'IBM Plex Sans', sans-serif",
    displayFont: "'Space Grotesk', 'IBM Plex Sans KR', sans-serif",
    monoFont: "'JetBrains Mono', 'Nanum Gothic Coding', monospace",
    bgCanvas: "#0e1622",
    bgElev: "linear-gradient(180deg, rgba(24,36,54,0.94) 0%, rgba(17,27,43,0.92) 100%)",
    bgSunk: "rgba(8,15,26,0.9)",
    fg: "#f3f9ff",
    fgMuted: "#9fb6d0",
    fgSubtle: "#6a87a9",
    border: "rgba(103,175,255,0.28)",
    borderSoft: "rgba(103,175,255,0.14)",
    brand: "#61c8ff",
    brandDeep: "#2896e6",
    brandFg: "#07111d",
    accent: "#b5f0ff",
    success: "#7de5a8",
    warning: "#ffd166",
    danger: "#ff7da6",
    brandText: "#61c8ff",
    dangerText: "#ff7da6",
    avatarShape: "hexagon",
    useLineIcons: true,
    railBg: "linear-gradient(180deg, #091320 0%, #050b14 100%)",
    railExtra: {
  "borderRight": "1px solid rgba(103,175,255,0.16)"
  },
    logoBg: "rgba(97,200,255,0.08)",
    logoFg: "#8fe7ff",
    logoShadow: "inset 0 0 0 1px rgba(97,200,255,0.7), 0 0 14px rgba(97,200,255,0.25)",
    iconFg: "#6c88aa",
    iconActiveBg: "rgba(97,200,255,0.12)",
    iconActiveFg: "#8fe7ff",
    iconActiveShadow: "inset 0 0 0 1px rgba(97,200,255,0.55), 0 0 14px rgba(97,200,255,0.24)",
    badgeBg: "#ff7da6",
    badgeFg: "#07111d",
    unreadBg: "#61c8ff",
    unreadFg: "#07111d",
    projectBg: "linear-gradient(180deg, rgba(7,15,27,0.95) 0%, rgba(8,14,24,0.88) 100%)",
    itemActiveBg: "rgba(97,200,255,0.12)",
    itemActiveFg: "#e9f7ff",
    topBarBg: "linear-gradient(180deg, rgba(18,30,48,0.94), rgba(9,17,28,0.88))",
    topBarBorder: "rgba(103,175,255,0.22)",
    heroBg: "linear-gradient(135deg, rgba(38,60,91,0.92), rgba(18,30,48,0.94) 42%, rgba(12,20,33,0.92) 100%)",
    heroBorder: "rgba(103,175,255,0.24)",
    heroValue: "#f3f9ff",
    heroLabel: "#9fb6d0",
    panelBg: "linear-gradient(180deg, rgba(24,36,54,0.94), rgba(17,27,43,0.92))",
    panelHeaderBg: "linear-gradient(180deg, rgba(255,255,255,0.05), rgba(97,200,255,0.03))",
    panelBorder: "rgba(103,175,255,0.22)",
    panelShadow: "inset 0 0 0 1px rgba(103,175,255,0.08), 0 0 22px rgba(97,200,255,0.14)",
    panelRadius: 0,
    panelClip: "polygon(0 0, calc(100% - 10px) 0, 100% 10px, 100% 100%, 10px 100%, 0 calc(100% - 10px))",
    insightBg: "rgba(255,255,255,0.04)",
    insightColor: "#9fb6d0",
    insightBorder: "rgba(103,175,255,0.16)",
    actionPrimaryBg: "rgba(97,200,255,0.16)",
    actionPrimaryFg: "#8fe7ff",
    actionSecondaryBg: "rgba(255,255,255,0.04)",
    actionSecondaryFg: "#f3f9ff",
    actionSecondaryBorder: "rgba(103,175,255,0.22)",
    cardTitleStyle: "bar",
    approvalBodyStyle: "plain",
    miniBtnStyle: "notched",
    gaugeGlow: 1,
    messengerHeaderPolicy: "stacked",
    badgeRadius: "square",
    messageLayout: "bubbles",
    titlePrefix: "",
    typeScaleOffset: 0,
    bubbleMineBg: "rgba(97,200,255,0.16)",
    bubbleMineFg: "#e9f7ff",
    bubbleMineBorder: "rgba(97,200,255,0.6)",
    bubbleOtherBg: "#16243a",
    bubbleOtherBorder: "rgba(103,175,255,0.22)",
    bubbleMineClip: "polygon(0 0, calc(100% - 10px) 0, 100% 10px, 100% 100%, 0 100%)",
    bubbleOtherClip: "polygon(10px 0, 100% 0, 100% 100%, 0 100%, 0 10px)",
    avatarClip: "polygon(25% 0, 75% 0, 100% 50%, 75% 100%, 25% 100%, 0 50%)",
    controlClip: "polygon(0 0, calc(100% - 8px) 0, 100% 8px, 100% 100%, 8px 100%, 0 calc(100% - 8px))",
    whisperFg: "#b5f0ff",
    whisperBorder: "rgba(181,240,255,0.5)",
    whisperBg: "rgba(181,240,255,0.05)",
    noticeBg: "rgba(103,175,255,0.09)",
    noticeFg: "#9fb6d0",
    narrationBg: "rgba(103,175,255,0.09)",
    narrationFg: "#b9d8f4",
    narrationFontStyle: "italic",
    namePalette: ["#61c8ff", "#7de5a8", "#ffd166", "#ff7da6"],
    namePaletteFg: "#07111d",
    logMark: "#9fb6d0",
    screenOverlay: "none",
  },
  'retro-light': {
    themeKey: "retro",
    mode: "light",
    font: "'JetBrains Mono', 'Nanum Gothic Coding', monospace",
    displayFont: "'JetBrains Mono', 'Nanum Gothic Coding', monospace",
    monoFont: "'JetBrains Mono', 'Nanum Gothic Coding', monospace",
    bgCanvas: "#ececec",
    bgElev: "#f6f6f6",
    bgSunk: "#e3e3e3",
    fg: "#1c1c1c",
    fgMuted: "#595959",
    fgSubtle: "#6b6b6b",
    border: "#a8a8a8",
    borderSoft: "#d0d0d0",
    brand: "#1c1c1c",
    brandDeep: "#3a3a3a",
    brandFg: "#f6f6f6",
    accent: "#1c1c1c",
    success: "#1c1c1c",
    warning: "#1c1c1c",
    danger: "#1c1c1c",
    brandText: "#1c1c1c",
    dangerText: "#1c1c1c",
    avatarShape: "status",
    useLineIcons: true,
    railBg: "#dddddd",
    railExtra: {
  "borderRight": "1px solid #d0d0d0"
  },
    logoBg: "transparent",
    logoFg: "#1c1c1c",
    logoShadow: "inset 0 0 0 1px #1c1c1c",
    iconFg: "#595959",
    iconActiveBg: "#f6f6f6",
    iconActiveFg: "#1c1c1c",
    iconActiveShadow: "inset 0 0 0 1px #1c1c1c",
    badgeBg: "#1c1c1c",
    badgeFg: "#f6f6f6",
    unreadBg: "#1c1c1c",
    unreadFg: "#f6f6f6",
    projectBg: "#f6f6f6",
    itemActiveBg: "#f6f6f6",
    itemActiveFg: "#1c1c1c",
    topBarBg: "#e3e3e3",
    topBarBorder: "#d0d0d0",
    heroBg: "#f6f6f6",
    heroBorder: "#a8a8a8",
    heroValue: "#1c1c1c",
    heroLabel: "#595959",
    panelBg: "#f6f6f6",
    panelHeaderBg: "#e3e3e3",
    panelBorder: "#a8a8a8",
    panelShadow: "0 1px 2px rgba(0,0,0,0.05)",
    panelRadius: 0,
    panelClip: "none",
    insightBg: "#e3e3e3",
    insightColor: "#595959",
    insightBorder: "#a8a8a8",
    actionPrimaryBg: "#1c1c1c",
    actionPrimaryFg: "#f6f6f6",
    actionSecondaryBg: "#f6f6f6",
    actionSecondaryFg: "#1c1c1c",
    actionSecondaryBorder: "#a8a8a8",
    cardTitleStyle: "ascii",
    approvalBodyStyle: "quote",
    miniBtnStyle: "text",
    gaugeGlow: 0,
    messengerHeaderPolicy: "mono-prefix",
    badgeRadius: "square",
    messageLayout: "log",
    titlePrefix: "> ",
    typeScaleOffset: -1,
    bubbleMineBg: "#1c1c1c",
    bubbleMineFg: "#f6f6f6",
    bubbleMineBorder: "#1c1c1c",
    bubbleOtherBg: "#f6f6f6",
    bubbleOtherBorder: "#a8a8a8",
    bubbleMineClip: "none",
    bubbleOtherClip: "none",
    avatarClip: "none",
    controlClip: "none",
    whisperFg: "#9a5000",
    whisperBorder: "#9a5000",
    whisperBg: "transparent",
    noticeBg: "transparent",
    noticeFg: "#595959",
    narrationBg: "transparent",
    narrationFg: "#3a3a3a",
    narrationFontStyle: "italic",
    namePalette: ["#1c1c1c", "#1c1c1c", "#1c1c1c", "#1c1c1c"],
    namePaletteFg: "#f6f6f6",
    logMark: "#595959",
    screenOverlay: "none",
  },
  'retro-dark': {
    themeKey: "retro",
    mode: "dark",
    font: "'JetBrains Mono', 'Nanum Gothic Coding', monospace",
    displayFont: "'JetBrains Mono', 'Nanum Gothic Coding', monospace",
    monoFont: "'JetBrains Mono', 'Nanum Gothic Coding', monospace",
    bgCanvas: "#0a0d09",
    bgElev: "#10150f",
    bgSunk: "#070b07",
    fg: "#d8ead7",
    fgMuted: "#9bc29b",
    fgSubtle: "#577457",
    border: "#203425",
    borderSoft: "#132217",
    brand: "#89f09a",
    brandDeep: "#5fc271",
    brandFg: "#081008",
    accent: "#f5a24a",
    success: "#8cf59e",
    warning: "#f7b267",
    danger: "#d77952",
    brandText: "#89f09a",
    dangerText: "#d77952",
    avatarShape: "status",
    useLineIcons: true,
    railBg: "#080b08",
    railExtra: {
  "borderRight": "1px solid #203425"
  },
    logoBg: "transparent",
    logoFg: "#f5a24a",
    logoShadow: "inset 0 0 0 1px #2d4a31, 0 0 10px rgba(245,162,74,0.18)",
    iconFg: "#4f8f59",
    iconActiveBg: "#101712",
    iconActiveFg: "#f5a24a",
    iconActiveShadow: "inset 0 0 0 1px #335338, 0 0 8px rgba(245,162,74,0.16)",
    badgeBg: "#f5a24a",
    badgeFg: "#081008",
    unreadBg: "#89f09a",
    unreadFg: "#081008",
    projectBg: "#090d09",
    itemActiveBg: "#121912",
    itemActiveFg: "#c5ff9a",
    topBarBg: "#0c100c",
    topBarBorder: "#1e2c1f",
    heroBg: "#0f140f",
    heroBorder: "#213021",
    heroValue: "#e9f3e7",
    heroLabel: "#9bc29b",
    panelBg: "#101410",
    panelHeaderBg: "#0d110d",
    panelBorder: "#213021",
    panelShadow: "0 0 0 1px rgba(245,180,103,0.08), 0 0 16px rgba(245,180,103,0.06)",
    panelRadius: 0,
    panelClip: "none",
    insightBg: "#121712",
    insightColor: "#9bc29b",
    insightBorder: "#1f2b1f",
    actionPrimaryBg: "#162116",
    actionPrimaryFg: "#f5b467",
    actionSecondaryBg: "#121712",
    actionSecondaryFg: "#d8ead7",
    actionSecondaryBorder: "#294129",
    cardTitleStyle: "ascii",
    approvalBodyStyle: "quote",
    miniBtnStyle: "text",
    gaugeGlow: 0,
    messengerHeaderPolicy: "mono-prefix",
    badgeRadius: "square",
    messageLayout: "log",
    titlePrefix: "> ",
    typeScaleOffset: -1,
    bubbleMineBg: "#132015",
    bubbleMineFg: "#c5ff9a",
    bubbleMineBorder: "#89f09a",
    bubbleOtherBg: "#10150f",
    bubbleOtherBorder: "#2f4c35",
    bubbleMineClip: "none",
    bubbleOtherClip: "none",
    avatarClip: "none",
    controlClip: "none",
    whisperFg: "#f5a24a",
    whisperBorder: "#f5a24a",
    whisperBg: "transparent",
    noticeBg: "transparent",
    noticeFg: "#9bc29b",
    narrationBg: "transparent",
    narrationFg: "#c7e5c6",
    narrationFontStyle: "italic",
    namePalette: ["#7fd6e0", "#e8d27a", "#c9a8ff", "#e08a63"],
    namePaletteFg: "#081008",
    logMark: "#9bc29b",
    screenOverlay: "repeating-linear-gradient(0deg, rgba(137,240,154,0.035) 0px, rgba(137,240,154,0.035) 1px, transparent 1px, transparent 3px)",
  },
};

export const THEME_MATRIX: ReadonlyArray<{
  key: ThemeComboKey;
  themeKey: ThemeKey;
  mode: ThemeMode;
  label: string;
}> = [
  { key: 'tactical-light', themeKey: 'tactical', mode: 'light', label: 'Tactical · Light' },
  { key: 'retro-light',    themeKey: 'retro',    mode: 'light', label: 'Retro · Light' },
  { key: 'tactical-dark',  themeKey: 'tactical', mode: 'dark',  label: 'Tactical · Dark' },
  { key: 'retro-dark',     themeKey: 'retro',    mode: 'dark',  label: 'Retro · Dark' },
];

export function comboKey(themeKey: ThemeKey, mode: ThemeMode): ThemeComboKey {
  return `${themeKey}-${mode}` as ThemeComboKey;
}

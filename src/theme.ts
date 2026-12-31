import { alpha, createTheme, darken } from "@mui/material/styles";
import { MOTION_THEME } from "./core/motion";
import type { Category } from "./core/types";

/**
 * Accent colours. `desk` is the computer layouts' bright accent (text and icons on the dark theme);
 * `deep` is a darker shade with at least 4.5:1 contrast for white text on it and as text on the light
 * theme (WCAG AA), used for filled buttons and for the light computer theme.
 */
export const ACCENTS: Record<string, { dark: string; light: string; desk: string; deep: string; name: string }> = {
  "#9ecaff": { dark: "#9ecaff", light: "#0b61a4", desk: "#4b8df8", deep: "#2e6bd6", name: "Blue" },
  "#7fd8be": { dark: "#7fd8be", light: "#006b55", desk: "#1f9e74", deep: "#147a59", name: "Green" },
  "#d0bcff": { dark: "#d0bcff", light: "#6750a4", desk: "#8462f0", deep: "#6f4ee0", name: "Purple" },
  "#ffb68e": { dark: "#ffb68e", light: "#9a4600", desk: "#e3742d", deep: "#b9561a", name: "Orange" },
  "#ffb0c8": { dark: "#ffb0c8", light: "#984061", desk: "#dc4f86", deep: "#c13a70", name: "Pink" },
};

/** Surfaces on computers: calm neutral greys instead of the phone's blue-tinted ones. */
export const DESK = {
  dark: { side: "#1e1f23", main: "#18191c", pane: "#1c1d21", card: "#24252a", cardHover: "#2b2c32", line: "#2c2e34", field: "#26272c" },
  light: { side: "#f1f1f4", main: "#fbfbfc", pane: "#f6f6f8", card: "#ffffff", cardHover: "#f3f3f6", line: "#e4e5ea", field: "#ececf0" },
};

export function makeTheme(mode: "light" | "dark", accent: string, desk = false) {
  const a = ACCENTS[accent] || ACCENTS["#9ecaff"];
  const dark = mode === "dark";
  const primary = desk ? (dark ? a.desk : a.deep) : dark ? a.dark : a.light;
  const d = dark ? DESK.dark : DESK.light;
  const base = createTheme({
    palette: {
      mode,
      primary: { main: primary, contrastText: desk || !dark ? "#ffffff" : "#00213f" },
      secondary: { main: dark ? "#bcc7db" : "#535f70" },
      background: desk ? { default: d.main, paper: dark ? "#25262b" : "#ffffff" } : { default: dark ? "#0f1318" : "#f6f8fb", paper: dark ? "#181c22" : "#ffffff" },
      text: desk ? { primary: dark ? "#ececf0" : "#1b1c20", secondary: dark ? "#9b9da6" : "#6a6d77" } : { primary: dark ? "#e2e2e9" : "#191c20", secondary: dark ? "#a9b0ba" : "#5a616b" },
      divider: desk ? d.line : dark ? "#2a3038" : "#dfe3ea",
      success: { main: dark ? "#8fd6a8" : "#1f7a45" },
      warning: { main: dark ? "#f0c674" : "#8a5a00" },
      error: { main: dark ? "#ffb4ab" : "#ba1a1a" },
    },
    shape: { borderRadius: 16 },
    transitions: MOTION_THEME,
    typography: {
      fontFamily: 'system-ui, -apple-system, "Segoe UI", Roboto, "Noto Sans", "Noto Sans Bengali", sans-serif',
      h5: { fontWeight: 700 },
      h6: { fontWeight: 700 },
      subtitle1: { fontWeight: 600 },
      button: { textTransform: "none", fontWeight: 600, fontSize: "1rem" },
    },
    components: {
      MuiButton: {
        styleOverrides: { root: { borderRadius: 999, paddingInline: 20, minHeight: 44 } },
        defaultProps: { disableElevation: true },
      },
      // Each screen has one (hidden) h1; the visible titles under it are h2, so heading levels never skip.
      MuiTypography: { defaultProps: { variantMapping: { h4: "h2", h5: "h2", h6: "h2", subtitle1: "h2", subtitle2: "h3" } } },
      MuiPaper: { styleOverrides: { root: { backgroundImage: "none" } } },
      MuiCard: {
        styleOverrides: {
          root: { borderRadius: 20, border: `1px solid ${dark ? "#262c34" : "#e3e7ee"}`, boxShadow: "none" },
        },
      },
      MuiBottomNavigation: { styleOverrides: { root: { height: 72, backgroundColor: dark ? "#161a20" : "#eef2f7" } } },
      MuiBottomNavigationAction: {
        styleOverrides: {
          root: { minWidth: 0, paddingTop: 6, "& .nav-pill": { position: "relative", isolation: "isolate" }, "&.Mui-selected .nav-pill::before": { content: '""', position: "absolute", inset: 0, zIndex: -1, borderRadius: "inherit", backgroundColor: alpha(primary, dark ? 0.22 : 0.16), animation: "navGrow var(--go-mid)" } },
          label: { fontSize: "0.75rem", "&.Mui-selected": { fontSize: "0.75rem", fontWeight: 700 } },
        },
      },
      MuiDialog: { styleOverrides: { paper: { borderRadius: 24 } } },
      MuiChip: { styleOverrides: { root: { borderRadius: 10, fontWeight: 600 } } },
      MuiListItemButton: { styleOverrides: { root: { borderRadius: 14 } } },
      MuiTextField: { defaultProps: { variant: "outlined" } },
      MuiOutlinedInput: { styleOverrides: { root: { borderRadius: 14 } } },
      MuiLinearProgress: { styleOverrides: { root: { borderRadius: 4, height: 6 } } },
    },
  });
  if (!desk) return base;
  // Desktop: mouse-sized controls, tighter radii.
  return createTheme(base, {
    typography: { button: { fontSize: "0.875rem" } },
    components: {
      MuiButton: {
        styleOverrides: {
          root: { borderRadius: 10, paddingInline: 14, minHeight: 36 },
          // Filled buttons use the deep shade, so white text on them stays readable (4.5:1).
          containedPrimary: { backgroundColor: a.deep, "&:hover": { backgroundColor: darken(a.deep, 0.12) } },
        },
      },
      MuiListItemButton: { styleOverrides: { root: { borderRadius: 10 } } },
      MuiCard: { styleOverrides: { root: { borderRadius: 14, border: `1px solid ${d.line}`, backgroundColor: d.card } } },
      MuiMenu: { styleOverrides: { paper: { borderRadius: 12, border: `1px solid ${d.line}`, minWidth: 220 } } },
      MuiMenuItem: { styleOverrides: { root: { fontSize: "0.875rem", minHeight: 36, borderRadius: 8, marginInline: 6 } } },
      MuiTooltip: { defaultProps: { enterDelay: 500 }, styleOverrides: { tooltip: { fontSize: "0.75rem", borderRadius: 8 } } },
      MuiChip: { styleOverrides: { root: { borderRadius: 999, fontWeight: 600 } } },
      MuiOutlinedInput: { styleOverrides: { root: { borderRadius: 10 } } },
      MuiDialog: { styleOverrides: { paper: { borderRadius: 16 } } },
    },
  });
}

export const CATEGORY_COLORS: Record<Category, { dark: [string, string]; light: [string, string]; bar: string }> = {
  photo: { dark: ["#f2b8a6", "#40271f"], light: ["#a43f1c", "#ffe3d9"], bar: "#f4a58a" },
  video: { dark: ["#bec2ff", "#2b2f52"], light: ["#4a4fb0", "#e2e1ff"], bar: "#b4b8ff" },
  audio: { dark: ["#9fd9b6", "#1d3428"], light: ["#1f6b42", "#d6f2e0"], bar: "#8fd6b0" },
  document: { dark: ["#a9c8ff", "#1c2f4a"], light: ["#1d5aa8", "#dce8ff"], bar: "#9ccaff" },
  archive: { dark: ["#f0c674", "#3d321a"], light: ["#7d5800", "#fbe9c0"], bar: "#f0c674" },
  other: { dark: ["#c6c8cd", "#2a2d32"], light: ["#4b5058", "#e5e7eb"], bar: "#b5b8bd" },
};

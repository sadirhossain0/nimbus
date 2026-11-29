import { alpha, createTheme } from "@mui/material/styles";
import type { Category } from "./core/types";

export const ACCENTS: Record<string, { dark: string; light: string; name: string }> = {
  "#9ecaff": { dark: "#9ecaff", light: "#0b61a4", name: "Blue" },
  "#7fd8be": { dark: "#7fd8be", light: "#006b55", name: "Green" },
  "#d0bcff": { dark: "#d0bcff", light: "#6750a4", name: "Purple" },
  "#ffb68e": { dark: "#ffb68e", light: "#9a4600", name: "Orange" },
  "#ffb0c8": { dark: "#ffb0c8", light: "#984061", name: "Pink" },
};

export function makeTheme(mode: "light" | "dark", accent: string) {
  const a = ACCENTS[accent] || ACCENTS["#9ecaff"];
  const dark = mode === "dark";
  const primary = dark ? a.dark : a.light;
  return createTheme({
    palette: {
      mode,
      primary: { main: primary, contrastText: dark ? "#00213f" : "#ffffff" },
      secondary: { main: dark ? "#bcc7db" : "#535f70" },
      background: { default: dark ? "#0f1318" : "#f6f8fb", paper: dark ? "#181c22" : "#ffffff" },
      text: { primary: dark ? "#e2e2e9" : "#191c20", secondary: dark ? "#a9b0ba" : "#5a616b" },
      divider: dark ? "#2a3038" : "#dfe3ea",
      success: { main: dark ? "#8fd6a8" : "#1f7a45" },
      warning: { main: dark ? "#f0c674" : "#8a5a00" },
      error: { main: dark ? "#ffb4ab" : "#ba1a1a" },
    },
    shape: { borderRadius: 16 },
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
      MuiPaper: { styleOverrides: { root: { backgroundImage: "none" } } },
      MuiCard: {
        styleOverrides: {
          root: { borderRadius: 20, border: `1px solid ${dark ? "#262c34" : "#e3e7ee"}`, boxShadow: "none" },
        },
      },
      MuiBottomNavigation: { styleOverrides: { root: { height: 72, backgroundColor: dark ? "#161a20" : "#eef2f7" } } },
      MuiBottomNavigationAction: {
        styleOverrides: {
          root: { minWidth: 0, paddingTop: 6, "&.Mui-selected .nav-pill": { backgroundColor: alpha(primary, dark ? 0.22 : 0.16) } },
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
}

export const CATEGORY_COLORS: Record<Category, { dark: [string, string]; light: [string, string]; bar: string }> = {
  photo: { dark: ["#f2b8a6", "#40271f"], light: ["#a43f1c", "#ffe3d9"], bar: "#f4a58a" },
  video: { dark: ["#bec2ff", "#2b2f52"], light: ["#4a4fb0", "#e2e1ff"], bar: "#b4b8ff" },
  audio: { dark: ["#9fd9b6", "#1d3428"], light: ["#1f6b42", "#d6f2e0"], bar: "#8fd6b0" },
  document: { dark: ["#a9c8ff", "#1c2f4a"], light: ["#1d5aa8", "#dce8ff"], bar: "#9ccaff" },
  archive: { dark: ["#f0c674", "#3d321a"], light: ["#7d5800", "#fbe9c0"], bar: "#f0c674" },
  other: { dark: ["#c6c8cd", "#2a2d32"], light: ["#4b5058", "#e5e7eb"], bar: "#b5b8bd" },
};

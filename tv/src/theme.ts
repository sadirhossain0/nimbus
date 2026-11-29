import { createTheme } from "@mui/material";

export const ACCENT = "linear-gradient(135deg, #8b5cff 0%, #ff4d7d 100%)";
export const ACCENT_SOLID = "#9d6bff";

export const theme = createTheme({
  palette: {
    mode: "dark",
    primary: { main: ACCENT_SOLID, contrastText: "#fff" },
    secondary: { main: "#ff4d7d" },
    background: { default: "#0b0a10", paper: "#17151f" },
    text: { primary: "#f4f2fb", secondary: "rgba(244,242,251,0.66)" },
    divider: "rgba(255,255,255,0.08)",
  },
  shape: { borderRadius: 12 },
  typography: {
    fontFamily: 'Inter, "SF Pro Display", Roboto, "Segoe UI", system-ui, sans-serif',
    h1: { fontWeight: 900, letterSpacing: "-0.02em" },
    h2: { fontWeight: 900, letterSpacing: "-0.02em" },
    h3: { fontWeight: 800, letterSpacing: "-0.01em" },
    h4: { fontWeight: 800 },
    h5: { fontWeight: 800 },
    h6: { fontWeight: 700 },
    button: { textTransform: "none", fontWeight: 700 },
  },
  components: {
    MuiButtonBase: { defaultProps: { disableRipple: false } },
    MuiButton: {
      styleOverrides: {
        root: {
          borderRadius: 10,
          "&:focus-visible, &.Mui-focusVisible": { outline: "3px solid #fff", outlineOffset: 3 },
        },
      },
    },
    MuiIconButton: {
      styleOverrides: { root: { "&:focus-visible, &.Mui-focusVisible": { outline: "3px solid #fff", outlineOffset: 2 } } },
    },
    MuiDialog: { styleOverrides: { paper: { backgroundImage: "none", border: "1px solid rgba(255,255,255,0.08)" } } },
    MuiPaper: { styleOverrides: { root: { backgroundImage: "none" } } },
  },
});

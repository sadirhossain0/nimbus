// Keeps a failing map (or its code failing to load) from taking down the rest of the app.
import { Box, Button, Typography } from "@mui/material";
import { Component, type ReactNode } from "react";

export class MapBoundary extends Component<{ children: ReactNode }, { error: string }> {
  state = { error: "" };
  static getDerivedStateFromError(e: any) {
    return { error: String(e?.message || e).slice(0, 200) };
  }
  componentDidCatch(e: any) {
    console.error("map failed", e);
  }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <Box sx={{ position: "absolute", inset: 0, display: "grid", placeItems: "center" }} data-testid="places-failed">
        <Box sx={{ textAlign: "center", maxWidth: 360 }}>
          <Typography fontWeight={700}>The map couldn't start</Typography>
          <Typography fontSize={13.5} color="text.secondary" sx={{ mt: 0.5 }}>Check the internet connection and try again.</Typography>
          <Button sx={{ mt: 1.5 }} onClick={() => this.setState({ error: "" })}>Try again</Button>
        </Box>
      </Box>
    );
  }
}

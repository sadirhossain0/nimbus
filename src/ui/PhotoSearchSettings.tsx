// Settings → Photo search: find photos by what's in them, worked out on this device.
import { ImageSearchRounded } from "@mui/icons-material";
import { Alert, Box, Button, LinearProgress, ListItem, ListItemIcon, ListItemText, Switch, Typography } from "@mui/material";
import { DOWNLOAD_MB, removePhotoSearch, setPhotoSearch, usePhotoAI } from "../core/photoAI";
import { useEngines } from "../core/engines";
import { confirm, notify } from "./store";

const mb = (n: number) => `${Math.round(n / 1e6)} MB`;

export function PhotoSearchSettings() {
  const inside = useEngines((s) => s.bundled);
  const { on, phase, got, size, done, total, error } = usePhotoAI();
  const status =
    phase === "download" ? (size ? `${inside ? "Loading" : "Downloading"} the photo model… ${mb(got)} of ${mb(Math.max(size, DOWNLOAD_MB * 1e6 * 0.9))}` : "Getting ready…")
    : phase === "index" ? `Looking at your photos… ${done} of ${total}`
    : phase === "ready" ? `Ready · ${total} photo${total === 1 ? "" : "s"}`
    : "";
  return (
    <>
      <ListItem secondaryAction={<Switch edge="end" checked={on} onChange={(e) => setPhotoSearch(e.target.checked)} inputProps={{ "aria-label": "Search photos by what's in them", "data-testid": "photoai-on" } as any} />}>
        <ListItemIcon><ImageSearchRounded /></ListItemIcon>
        <ListItemText
          primary="Search photos by what's in them"
          secondary={`Type things like "beach", "dog" or "birthday cake" in search. Works on this device: your photos and searches aren't sent anywhere. ${inside ? "The model comes with the app, so nothing is downloaded." : `The first time, about ${DOWNLOAD_MB} MB is downloaded once.`}`}
        />
      </ListItem>
      {on && (
        <Box sx={{ px: 2, pb: 2 }} data-testid="photoai-status">
          {error ? (
            <Alert severity="warning" action={<Button color="inherit" size="small" onClick={() => setPhotoSearch(true)}>Try again</Button>}>{error}</Alert>
          ) : (
            <>
              <Typography variant="body2" color="text.secondary">{status}</Typography>
              {(phase === "download" || phase === "index") && (
                <LinearProgress sx={{ mt: 1 }} variant={phase === "download" && !size ? "indeterminate" : "determinate"} value={phase === "download" ? (size ? (got / size) * 100 : 0) : total ? (done / total) * 100 : 0} />
              )}
              {phase === "ready" || phase === "index" ? (
                <Typography variant="caption" color="text.secondary" component="div" sx={{ mt: 1 }}>
                  Things and places work best ("dog", "pizza", "snow", "Eiffel Tower"); English words only. New photos are added while Nimbus is open.
                </Typography>
              ) : null}
            </>
          )}
        </Box>
      )}
      {(on || phase !== "off" || done > 0) && (
        <Box sx={{ px: 2, pb: 2, mt: on ? -1 : 0 }}>
          <Button size="small" sx={{ ml: -1 }} data-testid="photoai-remove" onClick={async () => {
            if (await confirm("Remove photo search?", "The photo model and what it learned about your photos are deleted from this device. Your photos stay as they are.", "Remove")) {
              await removePhotoSearch();
              notify("Photo search removed from this device");
            }
          }}>Remove from this device</Button>
        </Box>
      )}
    </>
  );
}

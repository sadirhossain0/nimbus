// Settings → People in photos: group photos by who's in them, worked out on this device.
import { FaceRetouchingNaturalRounded } from "@mui/icons-material";
import { Alert, Box, Button, LinearProgress, ListItem, ListItemIcon, ListItemText, Switch, Typography } from "@mui/material";
import { PEOPLE_MODELS_MB, removePeople, setPeople, usePeople } from "../core/people";
import { usePhotoAI } from "../core/photoAI";
import { useEngines } from "../core/engines";
import { confirm, go, notify } from "./store";

const mb = (n: number) => `${Math.round(n / 1e6)} MB`;

export function PeopleSettings() {
  const inside = useEngines((s) => s.bundled);
  const { on, phase, got, size, done, total, error } = usePeople();
  const shared = usePhotoAI((s) => s.on);
  const status =
    phase === "download" ? (size ? `${inside ? "Loading" : "Downloading"} the face finder… ${mb(got)} of ${mb(size)}` : "Getting ready…")
    : phase === "index" ? `Looking for faces… ${done} of ${total} photos`
    : phase === "ready" ? `Ready · ${total} photo${total === 1 ? "" : "s"} looked at`
    : "";
  return (
    <>
      <ListItem secondaryAction={<Switch edge="end" checked={on} onChange={(e) => setPeople(e.target.checked)} inputProps={{ "aria-label": "Group photos by the people in them", "data-testid": "people-switch" } as any} />}>
        <ListItemIcon><FaceRetouchingNaturalRounded /></ListItemIcon>
        <ListItemText
          primary="Group photos by the people in them"
          secondary={`Finds faces and puts photos of the same person together, under People. Works on this device: photos, faces and names aren't sent anywhere or included in settings backups. ${inside ? "The face finder comes with the app, so nothing is downloaded." : `The first time, about ${shared ? PEOPLE_MODELS_MB : PEOPLE_MODELS_MB + 21} MB is downloaded once.`}`}
        />
      </ListItem>
      {on && (
        <Box sx={{ px: 2, pb: 2 }} data-testid="people-settings-status">
          {error ? (
            <Alert severity="warning" action={<Button color="inherit" size="small" onClick={() => setPeople(true)}>Try again</Button>}>{error}</Alert>
          ) : (
            <>
              <Typography variant="body2" color="text.secondary">{status}</Typography>
              {(phase === "download" || phase === "index") && (
                <LinearProgress sx={{ mt: 1 }} variant={phase === "download" && !size ? "indeterminate" : "determinate"} value={phase === "download" ? (size ? (got / size) * 100 : 0) : total ? (done / total) * 100 : 0} />
              )}
              <Button size="small" sx={{ ml: -1, mt: 1 }} onClick={() => go("media", { lb: { scope: "people" }, lbKind: "all" })}>Open People</Button>
            </>
          )}
        </Box>
      )}
      {(on || phase !== "off" || done > 0) && (
        <Box sx={{ px: 2, pb: 2, mt: on ? -1 : 0 }}>
          <Button size="small" sx={{ ml: -1 }} data-testid="people-remove" onClick={async () => {
            if (await confirm("Remove people in photos?", "The face finder, the faces it found and the names you gave are deleted from this device. Your photos stay as they are.", "Remove")) {
              await removePeople();
              notify("People in photos removed from this device");
            }
          }}>Remove from this device</Button>
        </Box>
      )}
    </>
  );
}

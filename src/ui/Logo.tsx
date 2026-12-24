import { Box, useTheme, type SxProps } from "@mui/material";

/** The logo, light or dark like the app. */
export const Logo = ({ sx }: { sx: SxProps }) => <Box component="img" src={`./icon-${useTheme().palette.mode}.svg`} alt="" sx={sx} />;

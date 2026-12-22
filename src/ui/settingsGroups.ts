/** Settings in a few groups instead of one long page. Each group lists the section titles it holds. */
export interface SettingsGroup {
  key: string;
  title: string;
  sub: string;
  sections: string[];
}

export const SETTINGS_GROUPS: SettingsGroup[] = [
  { key: "account", title: "Account & storage", sub: "Login, where files are kept, health", sections: ["Telegram account", "Storage destination"] },
  { key: "backup", title: "Backups", sub: "Camera, folders and your settings", sections: ["Camera backup", "Folder backup", "Copy of your library", "Copy on a second Telegram account", "Running in the background", "Import from Google Photos", "Backup & restore"] },
  { key: "sharing", title: "Sharing", sub: "Links, downloader bot, drive", sections: ["Upload links", "Album links", "Downloader bot", "Nimbus as a drive"] },
  { key: "search", title: "Smart search", sub: "Photos, people and text", sections: ["Photo search", "People in photos", "Text in photos and PDFs"] },
  { key: "uploads", title: "Uploads & playback", sub: "Splitting, checksums, autoplay", sections: ["Uploads & file splitting", "Playback"] },
  { key: "privacy", title: "Privacy & security", sub: "Vault, PIN, app lock", sections: ["Protected storage"] },
  { key: "appearance", title: "Appearance", sub: "Home screen, theme and colour", sections: ["Appearance"] },
  { key: "device", title: "This device", sub: "Cache and history", sections: ["Cache"] },
  { key: "about", title: "Updates & about", sub: "Version, what's new, help", sections: ["App updates", "About"] },
];

/** The group a section belongs to (for search results that open one setting). */
export const groupOf = (section: string) => SETTINGS_GROUPS.find((g) => g.sections.includes(section))?.key || "account";

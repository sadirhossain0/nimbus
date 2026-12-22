/** Nimbus's keyboard shortcuts, as the "Keyboard shortcuts" sheet lists them (computers only). */
import { altKey, isMac, modKey, type ShortcutGroup } from "../core/shortcutSheet";

export function nimbusShortcuts(): ShortcutGroup[] {
  const m = modKey(), a = altKey();
  const macApp = isMac() && !!(window as any).NimbusDesktop; // ⌘[ ⌘] and the swipe are the Mac app's
  return [
    {
      title: "Moving around",
      items: [
        { label: "Search everything", keys: [[m, "K"]] },
        { label: "Back", keys: [...(macApp ? [[m, "["]] : []), [a, "←"]] },
        { label: "Forward", keys: [...(macApp ? [[m, "]"]] : []), [a, "→"]] },
        ...(macApp ? [{ label: "Back on the trackpad", keys: [["Swipe right with two fingers"]] }] : []),
        { label: "Back and forward with the mouse", keys: [["Mouse side buttons"]] },
        { label: "Show this list", keys: [["?"]] },
      ],
    },
    {
      title: "Files",
      items: [
        { label: "Upload a copied picture or file here", keys: [[m, "V"]] },
        { label: "Select all", keys: [[m, "A"]] },
        { label: "Add a file to the selection", keys: [[m, "Click"]] },
        { label: "Select a range", keys: [["Shift", "Click"]] },
        { label: "Select several at once", keys: [["Drag a box from an empty spot"]] },
        { label: "Open the selected file", keys: [["Enter"]] },
        { label: "Rename", keys: [["F2"]] },
        { label: "Move to Trash", keys: isMac() ? [[m, "⌫"]] : [["Delete"]] },
        { label: "Clear the selection or close a menu", keys: [["Esc"]] },
      ],
    },
    {
      title: "Photos",
      items: [
        { label: "Previous or next photo", keys: [["←"], ["→"]] },
        { label: "Close the photo", keys: [["Esc"]] },
      ],
    },
  ];
}

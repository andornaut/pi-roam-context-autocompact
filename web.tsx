// The compaction Settings kind's page and central Preferences section, plus the plugin's texts.
import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { BuildIcon, thingPage } from "@earendil-works/pi-roam/v1/web";
import { preferenceSection } from "@earendil-works/pi-roam/v1/web/preferences";

import {
  CompactionSettingsForm,
  SETTINGS_READ,
} from "./compaction-settings.tsx";
import { CompactionSettingsKind } from "./contract.ts";
import { messages } from "./messages.ts";
import { ContextAutocompactPreferences } from "./preferences.tsx";

export default defineFacet((_host, self) => {
  thingPage(self, CompactionSettingsKind, {
    title: messages.message("kindTitle"),
    icon: BuildIcon,
    views: [],
    settings: { component: CompactionSettingsForm, read: SETTINGS_READ },
  });
  preferenceSection(self, {
    name: "context-autocompact",
    title: messages.message("kindTitle"),
    icon: BuildIcon,
    component: ContextAutocompactPreferences,
  });
  self.contribute(Translations, messages.translations);
});

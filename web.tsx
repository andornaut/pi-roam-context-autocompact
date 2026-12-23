// The compaction Settings kind's page: its title, icon and threshold form, plus its texts.
import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { BuildIcon, thingPage } from "@earendil-works/pi-roam/v1/web";
import {
  CompactionSettingsForm,
  SETTINGS_READ,
} from "./compaction-settings.tsx";
import { CompactionSettingsKind } from "./contract.ts";
import { messages } from "./messages.ts";

export default defineFacet((_host, self) => {
  thingPage(self, CompactionSettingsKind, {
    title: messages.message("kindTitle"),
    icon: BuildIcon,
    views: [],
    settings: { component: CompactionSettingsForm, read: SETTINGS_READ },
  });
  self.contribute(Translations, messages.translations);
});

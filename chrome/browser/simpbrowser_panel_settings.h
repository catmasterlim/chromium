// Copyright 2026 The SimpBrowser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#ifndef CHROME_BROWSER_SIMPBROWSER_PANEL_SETTINGS_H_
#define CHROME_BROWSER_SIMPBROWSER_PANEL_SETTINGS_H_

#include "chrome/common/simpbrowser_panel.mojom.h"
#include "mojo/public/cpp/bindings/pending_associated_receiver.h"

namespace content {
class RenderFrameHost;
}

namespace user_prefs {
class PrefRegistrySyncable;
}

namespace simpbrowser {

void RegisterPanelSettingsProfilePrefs(user_prefs::PrefRegistrySyncable* registry);

// Binds a per-frame receiver that reads/writes the profile-wide panel
// position. Off-the-record profiles keep it in memory only.
void BindPanelSettings(
    mojo::PendingAssociatedReceiver<chrome::mojom::SimpBrowserPanelSettings>
        receiver,
    content::RenderFrameHost* render_frame_host);

}  // namespace simpbrowser

#endif  // CHROME_BROWSER_SIMPBROWSER_PANEL_SETTINGS_H_

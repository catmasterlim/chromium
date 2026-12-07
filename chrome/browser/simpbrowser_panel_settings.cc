// Copyright 2026 The SimpBrowser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#include "chrome/browser/simpbrowser_panel_settings.h"

#include <algorithm>
#include <memory>
#include <utility>

#include "base/values.h"
#include "chrome/browser/profiles/profile.h"
#include "components/pref_registry/pref_registry_syncable.h"
#include "components/prefs/pref_service.h"
#include "components/prefs/scoped_user_pref_update.h"
#include "content/public/browser/global_routing_id.h"
#include "content/public/browser/render_frame_host.h"
#include "mojo/public/cpp/bindings/self_owned_associated_receiver.h"

namespace simpbrowser {
namespace {

constexpr char kSavePanelPosition[] = "simpbrowser.save_panel_position";
constexpr int kMaxCoordinate = 100000;

class PanelSettingsImpl : public chrome::mojom::SimpBrowserPanelSettings {
 public:
  explicit PanelSettingsImpl(content::GlobalRenderFrameHostId frame_id)
      : frame_id_(frame_id) {}

  void GetSavePanelPosition(GetSavePanelPositionCallback callback) override {
    PrefService* prefs = GetPrefs();
    if (!prefs) {
      std::move(callback).Run(false, 0, 0);
      return;
    }
    const base::DictValue& value = prefs->GetDict(kSavePanelPosition);
    const std::optional<int> left = value.FindInt("left");
    const std::optional<int> top = value.FindInt("top");
    if (!left || !top) {
      std::move(callback).Run(false, 0, 0);
      return;
    }
    std::move(callback).Run(true, std::clamp(*left, 0, kMaxCoordinate),
                            std::clamp(*top, 0, kMaxCoordinate));
  }

  void SetSavePanelPosition(bool has_position, int32_t left,
                            int32_t top) override {
    PrefService* prefs = GetPrefs();
    if (!prefs) {
      return;
    }
    if (!has_position) {
      prefs->ClearPref(kSavePanelPosition);
      return;
    }
    ScopedDictPrefUpdate update(prefs, kSavePanelPosition);
    update->Set("left", std::clamp(left, 0, kMaxCoordinate));
    update->Set("top", std::clamp(top, 0, kMaxCoordinate));
  }

 private:
  PrefService* GetPrefs() const {
    auto* frame = content::RenderFrameHost::FromID(frame_id_);
    if (!frame) {
      return nullptr;
    }
    return Profile::FromBrowserContext(frame->GetBrowserContext())->GetPrefs();
  }

  const content::GlobalRenderFrameHostId frame_id_;
};

}  // namespace

void RegisterPanelSettingsProfilePrefs(
    user_prefs::PrefRegistrySyncable* registry) {
  registry->RegisterDictionaryPref(kSavePanelPosition);
}

void BindPanelSettings(
    mojo::PendingAssociatedReceiver<chrome::mojom::SimpBrowserPanelSettings>
        receiver,
    content::RenderFrameHost* render_frame_host) {
  mojo::MakeSelfOwnedAssociatedReceiver(
      std::make_unique<PanelSettingsImpl>(render_frame_host->GetGlobalId()),
      std::move(receiver));
}

}  // namespace simpbrowser

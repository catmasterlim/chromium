// Copyright 2026 The SimpBrowser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#include "chrome/renderer/simpbrowser_youtube.h"

#include <string>
#include <tuple>

#include "base/strings/string_number_conversions.h"
#include "base/strings/string_util.h"
#include "chrome/grit/renderer_resources.h"
#include "third_party/blink/public/platform/scheduler/web_agent_group_scheduler.h"
#include "third_party/blink/public/platform/web_string.h"
#include "third_party/blink/public/web/web_document.h"
#include "third_party/blink/public/web/web_element.h"
#include "third_party/blink/public/web/web_local_frame.h"
#include "third_party/blink/public/web/web_script_source.h"
#include "ui/base/resource/resource_bundle.h"
#include "url/gurl.h"
#include "ui/gfx/geometry/rect.h"
#include "v8/include/v8-context.h"
#include "v8/include/v8-function.h"
#include "v8/include/v8-isolate.h"
#include "v8/include/v8-microtask-queue.h"

namespace {

bool IsYouTube(const GURL& url) {
  return url.SchemeIs("https") &&
         (url.DomainIs("youtube.com") || url.DomainIs("youtube-nocookie.com"));
}

// This callback is passed into a lexical closure, never installed on window.
// Revalidate the frame, option, target and visibility before native activation.
void ClickYouTubeSkipButton(const v8::FunctionCallbackInfo<v8::Value>& info) {
  info.GetReturnValue().Set(false);
  auto* frame = blink::WebLocalFrame::FrameForCurrentContext();
  if (!frame || info.Length() != 1 ||
      !IsYouTube(GURL(frame->GetDocument().Url())) ||
      frame->MainWorldScriptContext() != info.GetIsolate()->GetCurrentContext()) {
    return;
  }
  const auto document = frame->GetDocument();
  const auto root = document.DocumentElement();
  if (root.IsNull() || root.GetAttribute("data-simpbrowser-auto-skip") != "on") {
    return;
  }
  auto button = blink::WebElement::FromV8Value(info.GetIsolate(), info[0]);
  auto player = document.QuerySelector(
      "#movie_player, #player-container .html5-video-player");
  if (button.IsNull() || player.IsNull() || !button.IsConnected() ||
      button.GetDocument().GetFrame() != frame || !player.Contains(&button) ||
      button.VisibleBoundsInWidget().IsEmpty()) {
    return;
  }
  bool matched = false;
  for (const auto& node : player.QuerySelectorAll(
           ".ytp-skip-ad-button, .ytp-skip-ad-button-modern, "
           ".ytp-ad-skip-button, .ytp-ad-skip-button-modern, "
           ".ytp-ad-skip-button-slot button, .ytp-ad-skip-button-container button")) {
    auto target = node;
    if (!node.HasHTMLTagName("button") && node.GetAttribute("role") != "button") {
      auto child = node.QuerySelector("button, [role=button]");
      if (!child.IsNull()) {
        target = child;
      }
    }
    if (target == button) {
      matched = true;
      break;
    }
  }
  if (!matched) {
    for (const auto& node : player.QuerySelectorAll(
             ".ytp-ad-module button, .ytp-ad-module [role=button]")) {
      if (node != button) {
        continue;
      }
      std::string label = node.GetAttribute("aria-label").Utf8();
      if (label.empty()) {
        label = node.TextContent().Utf8();
      }
      label = base::ToLowerASCII(base::TrimWhitespaceASCII(label, base::TRIM_ALL));
      matched = label == "skip" || label == "skip ad" || label == "skip ads" ||
                label == "건너뛰기" || label == "광고 건너뛰기";
      break;
    }
  }
  if (matched) {
    // Blink sends trusted pointer/mouse/click events without granting transient
    // user activation (popup, clipboard and file-picker privileges stay gated).
    info.GetReturnValue().Set(button.SimulateAccessibilityClick());
  }
}

}  // namespace

void InstallSimpBrowserYouTube(blink::WebLocalFrame* frame) {
  const GURL url = frame->GetDocument().Url();
  if (!IsYouTube(url)) {
    return;
  }

  const std::string script =
      ui::ResourceBundle::GetSharedInstance().LoadDataResourceString(
          IDR_SIMPBROWSER_YOUTUBE_JS);
  v8::Isolate* isolate = frame->GetAgentGroupScheduler()->Isolate();
  v8::HandleScope handle_scope(isolate);
  auto context = frame->MainWorldScriptContext();
  if (context.IsEmpty()) {
    return;
  }
  v8::Context::Scope context_scope(context);
  v8::MicrotasksScope microtasks_scope(
      isolate, context->GetMicrotaskQueue(),
      v8::MicrotasksScope::kDoNotRunMicrotasks);
  auto factory = frame->ExecuteScriptAndReturnValue(blink::WebScriptSource(
      blink::WebString::FromUtf8("(function(simpbrowserNativeClick) {\n" +
                                 script + "\n})")));
  v8::Local<v8::Function> native_click;
  if (factory.IsEmpty() || !factory->IsFunction() ||
      !v8::Function::New(context, ClickYouTubeSkipButton).ToLocal(&native_click)) {
    return;
  }
  v8::Local<v8::Value> args[] = {native_click};
  std::ignore = frame->ExecuteMethodAndReturnValue(
      factory.As<v8::Function>(), context->Global(), 1, args);
}

bool BlockSimpBrowserYouTubeRequest(blink::WebLocalFrame* frame,
                                    const GURL& target) {
  if (!frame || !IsYouTube(frame->GetDocument().Url()) ||
      !target.SchemeIsHTTPOrHTTPS()) {
    return false;
  }
  blink::WebElement root = frame->GetDocument().DocumentElement();
  if (root.IsNull() || root.GetAttribute(blink::WebString::FromUtf8(
                           "data-simpbrowser-ad-policy")) != "on") {
    return false;
  }
  const auto path = target.path();
  const bool youtube_ad =
      target.DomainIs("youtube.com") &&
      (base::StartsWith(path, "/pagead/") || path == "/api/stats/ads" ||
       base::StartsWith(path, "/api/stats/ads/"));
  if (!youtube_ad && !target.DomainIs("doubleclick.net") &&
      !target.DomainIs("googlesyndication.com") &&
      !target.DomainIs("googleadservices.com")) {
    return false;
  }
  const auto counter =
      blink::WebString::FromUtf8("data-simpbrowser-native-blocks");
  uint64_t count = 0;
  if (!base::StringToUint64(root.GetAttribute(counter).Utf8(), &count)) {
    count = 0;
  }
  if (count < 1000000) {
    root.SetAttribute(
        counter, blink::WebString::FromUtf8(base::NumberToString(count + 1)));
  }
  return true;
}

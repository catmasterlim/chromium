// Copyright 2026 The SimpBrowser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#include "chrome/renderer/simpbrowser_video_save.h"

#include <string>
#include <tuple>

#include "chrome/grit/renderer_resources.h"
#include "mojo/public/cpp/bindings/pending_remote.h"
#include "services/network/public/mojom/fetch_api.mojom-shared.h"
#include "third_party/blink/public/platform/scheduler/web_agent_group_scheduler.h"
#include "third_party/blink/public/platform/web_string.h"
#include "third_party/blink/public/platform/web_url.h"
#include "third_party/blink/public/platform/web_url_request.h"
#include "third_party/blink/public/web/web_document.h"
#include "third_party/blink/public/web/web_element.h"
#include "third_party/blink/public/web/web_local_frame.h"
#include "third_party/blink/public/web/web_script_source.h"
#include "ui/base/resource/resource_bundle.h"
#include "url/gurl.h"
#include "v8/include/v8-context.h"
#include "v8/include/v8-function.h"
#include "v8/include/v8-isolate.h"
#include "v8/include/v8-microtask-queue.h"
#include "v8/include/v8-primitive.h"

namespace {

bool IsWebPage(const GURL& url) {
  return url.SchemeIsHTTPOrHTTPS();
}

// Downloads `url` only when it is the declared source of the given connected
// <video>/<audio> element (its src attribute or a child <source>) in the
// calling frame. The page cannot reach this callback: it is bound into the
// module's closure. Sandboxed frames without allow-downloads are refused.
void DownloadMediaSource(const v8::FunctionCallbackInfo<v8::Value>& info) {
  info.GetReturnValue().Set(false);
  auto* frame = blink::WebLocalFrame::FrameForCurrentContext();
  v8::Isolate* isolate = info.GetIsolate();
  if (!frame || info.Length() != 2 || !info[1]->IsString() ||
      !IsWebPage(GURL(frame->GetDocument().Url())) ||
      frame->MainWorldScriptContext() != isolate->GetCurrentContext() ||
      !frame->IsAllowedToDownload()) {
    return;
  }
  auto media = blink::WebElement::FromV8Value(isolate, info[0]);
  if (media.IsNull() || !media.IsConnected() ||
      media.GetDocument().GetFrame() != frame ||
      !(media.HasHTMLTagName("video") || media.HasHTMLTagName("audio"))) {
    return;
  }
  v8::String::Utf8Value value(isolate, info[1]);
  if (!*value) {
    return;
  }
  const GURL target(std::string(*value, value.length()));
  if (!target.is_valid() || !target.SchemeIsHTTPOrHTTPS()) {
    return;
  }
  const auto document = frame->GetDocument();
  auto declared = [&](const blink::WebElement& element) {
    const auto src = element.GetAttribute("src");
    return !src.IsEmpty() && GURL(document.CompleteURL(src)) == target;
  };
  bool matched = declared(media);
  if (!matched) {
    for (const auto& source : media.QuerySelectorAll("source")) {
      if (declared(source)) {
        matched = true;
        break;
      }
    }
  }
  if (!matched) {
    return;
  }
  blink::WebURLRequest request{blink::WebURL(target)};
  request.SetRequestorOrigin(document.GetSecurityOrigin());
  frame->SetReferrerForRequest(request, blink::WebURL());
  frame->DownloadURL(request, network::mojom::RedirectMode::kFollow,
                     mojo::NullRemote());
  info.GetReturnValue().Set(true);
}

}  // namespace

void InstallSimpBrowserVideoSave(blink::WebLocalFrame* frame) {
  if (!frame || !IsWebPage(GURL(frame->GetDocument().Url()))) {
    return;
  }
  const std::string script =
      ui::ResourceBundle::GetSharedInstance().LoadDataResourceString(
          IDR_SIMPBROWSER_VIDEO_SAVE_JS);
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
      blink::WebString::FromUtf8("(function(simpbrowserNativeDownload) {\n" +
                                 script + "\n})")));
  v8::Local<v8::Function> native_download;
  if (factory.IsEmpty() || !factory->IsFunction() ||
      !v8::Function::New(context, DownloadMediaSource)
           .ToLocal(&native_download)) {
    return;
  }
  v8::Local<v8::Value> args[] = {native_download};
  std::ignore = frame->ExecuteMethodAndReturnValue(
      factory.As<v8::Function>(), context->Global(), 1, args);
}

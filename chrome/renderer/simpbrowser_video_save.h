// Copyright 2026 The SimpBrowser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#ifndef CHROME_RENDERER_SIMPBROWSER_VIDEO_SAVE_H_
#define CHROME_RENDERER_SIMPBROWSER_VIDEO_SAVE_H_

namespace blink {
class WebLocalFrame;
}

// Installs the bundled video-save module on HTTP(S) frames. The module stays
// inert until the user opens its panel or enables capture for the site. A
// private callback lets it hand a media element's own source URL to the
// browser's download manager; it is never exposed on window.
void InstallSimpBrowserVideoSave(blink::WebLocalFrame* frame);

#endif  // CHROME_RENDERER_SIMPBROWSER_VIDEO_SAVE_H_

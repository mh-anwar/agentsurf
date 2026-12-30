# What Playwright's WebKit (built for Ubuntu) needs to run on NixOS: `with-webkit CMD...` runs a command with it.
# See scripts/with-webkit.sh.
{ pkgs ? import <nixpkgs> { } }:
let
  # WebKit initializes media sinks even for <video preload="none">.
  plugins = pkgs.lib.makeSearchPath "lib/gstreamer-1.0" (with pkgs.gst_all_1; [
    gstreamer.out gst-plugins-base gst-plugins-good
  ]);
  libs = pkgs.symlinkJoin {
    name = "webkit-libs";
    paths = map pkgs.lib.getLib (with pkgs; [
      libavif enchant libepoxy libevent gst_all_1.gstreamer.out gst_all_1.gst-plugins-base gst_all_1.gst-plugins-bad harfbuzzFull
      hyphen icu74 libjpeg8 lcms2 libmanette nghttp2 libopus libpsl libxml2_13
    ]);
  };
in
pkgs.writeShellScriptBin "with-webkit" ''
  # for programs that are not from nixpkgs (nix-ld); WebKit's own start script overwrites LD_LIBRARY_PATH
  export NIX_LD_LIBRARY_PATH="''${NIX_LD_LIBRARY_PATH:+$NIX_LD_LIBRARY_PATH:}${libs}/lib"
  # Loading libgstreamer alone leaves appsink and autoaudiosink undiscoverable.
  export GST_PLUGIN_PATH_1_0="${plugins}''${GST_PLUGIN_PATH_1_0:+:$GST_PLUGIN_PATH_1_0}"
  # Playwright looks for the libraries with ldd, which does not see nix-ld's
  export PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS=1
  # software graphics: without an EGL driver every page process aborts
  [ -e /run/opengl-driver/share/glvnd/egl_vendor.d ] || export __EGL_VENDOR_LIBRARY_FILENAMES=${pkgs.mesa}/share/glvnd/egl_vendor.d/50_mesa.json
  exec "$@"
''

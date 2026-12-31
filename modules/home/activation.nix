{
  lib,
  pkgs,
  vars,
  ...
}:
let
  # manimpango has no Linux wheels, so there the manim-explainer skill gets Manim from nixpkgs.
  linuxManim = pkgs.python3.withPackages (p: [
    (p.manim.overridePythonAttrs (old: {
      # Pillow 13 rejects the 2-D array Manim passes as an RGBA canvas, so ImageMobject crashed; fixed in 0.22.1.
      postPatch =
        (old.postPatch or "")
        + lib.optionalString (lib.versionOlder old.version "0.22.1") ''
          substituteInPlace manim/camera/camera.py --replace-fail \
            "np.zeros((self.pixel_height, self.pixel_width))," \
            "np.zeros((self.pixel_height, self.pixel_width, 4), dtype=np.uint8),"
        '';
    }))
  ]);
in
{
  home.activation = {
    # manim-explainer skill: Manim and the Kokoro/Whisper venv on the newest versions that pass its self-test,
    # built once per machine (the manim-explainer-upgrade job keeps them current). setup.py returns at once when
    # the toolchain exists; a failed build (offline) is retried on the next switch. Its self-test needs pgrep, ffmpeg
    # and LaTeX, which activation's own PATH lacks, so it runs after the packages are in place.
    installManimExplainer = lib.hm.dag.entryAfter [ "writeBoundary" "installPackages" ] ''
      ${lib.optionalString pkgs.stdenv.isLinux ''
        run mkdir -p "$HOME/.local/share/manim-explainer"
        run ln -sfn ${linuxManim} "$HOME/.local/share/manim-explainer/render"
      ''}
      PATH="$PATH:$HOME/.nix-profile/bin:/etc/profiles/per-user/${vars.user}/bin:/run/current-system/sw/bin:/opt/homebrew/bin:/usr/bin:/bin" \
        run env UV=${pkgs.uv}/bin/uv ${pkgs.python3}/bin/python3 \
        ${vars.repoDir}/agents/skills/manim-explainer/setup.py \
        || echo "warning: manim-explainer setup failed (reason above); next switch retries"
    '';

    # Unpinned: a pin lands in uv's receipt and would block `cswap upgrade`. --python
    # because uv would otherwise settle on the older system Python, which it rejects.
    installClaudeSwap = lib.hm.dag.entryAfter [ "writeBoundary" ] ''
      if [ ! -x "$HOME/.local/bin/cswap" ]; then
        run ${pkgs.uv}/bin/uv tool install --python 3.13 claude-swap \
          || echo "warning: could not install claude-swap (offline?); next switch retries"
      fi
    '';

    # Leaves the system resolver to Twingate; modules/darwin/default.nix routes ts.net.
    tailscaleAcceptDnsOff = lib.hm.dag.entryAfter [ "writeBoundary" ] ''
      ts=/Applications/Tailscale.app/Contents/MacOS/Tailscale
      if [ -x "$ts" ]; then
        run "$ts" set --accept-dns=false \
          || echo "warning: could not set Tailscale accept-dns=false; Twingate names may not resolve"
      fi
    '';

    # The installer edits rc files under $HOME, so it gets a throwaway HOME.
    installSurfpool = lib.hm.dag.entryAfter [ "writeBoundary" ] ''
      if [ ! -x "$HOME/.local/bin/surfpool" ]; then
        realHome="$HOME"
        tmpHome="$(mktemp -d)"
        (
          export HOME="$tmpHome" ZDOTDIR="$tmpHome"
          run ${pkgs.curl}/bin/curl -sL https://run.surfpool.run/ \
            | env PATH=${pkgs.curl}/bin:${pkgs.gnugrep}/bin:${pkgs.gzip}/bin:${pkgs.gnutar}/bin:${pkgs.coreutils}/bin:${pkgs.bash}/bin bash
        )
        if [ -x "$tmpHome/.local/bin/surfpool" ]; then
          mkdir -p "$realHome/.local/bin"
          mv "$tmpHome/.local/bin/surfpool" "$realHome/.local/bin/surfpool"
        fi
      fi
    '';

    trimGenerations = lib.hm.dag.entryAfter [ "linkGeneration" ] ''
      for p in "$genProfilePath" "$HOME/.local/state/nix/profiles/profile"; do
        [ -e "$p" ] && run ${pkgs.nix}/bin/nix-env --profile "$p" --delete-generations +5 2>/dev/null || true
      done
    '';
  };
}

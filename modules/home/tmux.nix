{ lib, pkgs, ... }:
let
  tmux = "${pkgs.tmux}/bin/tmux";
in
{
  # Plugins from nixpkgs (pinned) instead of tpm's runtime git clones. Output is
  # silenced: nixpkgs' continuum.tmux runs under `set -x`.
  xdg.dataFile."tmux/plugins.conf".text = ''
    run-shell "${pkgs.tmuxPlugins.resurrect.rtp} >/dev/null 2>&1"
    run-shell "${pkgs.tmuxPlugins.continuum.rtp} >/dev/null 2>&1"
  '';

  # macOS: no login agent. A server that launchd starts has no Developer Tools grant, so
  # Gatekeeper checks every new binary or script run in its panes: 286 ms each, against
  # 4 ms for a server started from a terminal or T3 Code (measured 2026-12-25). The first
  # `tmux` from Ghostty starts the server instead, and continuum restores the last save
  # then (@continuum-restore in tmux.conf).

  # Not "tmux.service": continuum (boot off) runs `systemctl --user disable tmux.service`
  # at server start, which deletes a linked unit of that name mid-start.
  systemd.user.services.tmux-server = lib.mkIf pkgs.stdenv.isLinux {
    Unit.Description = "tmux server";
    Service = {
      Type = "forking";
      ExecStart = "${tmux} start-server";
      ExecStop = "${tmux} kill-server";
    };
    Install.WantedBy = [ "default.target" ];
  };
}

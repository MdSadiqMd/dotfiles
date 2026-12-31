{
  self,
  lib,
  pkgs,
  vars,
  ...
}:
{
  imports = [
    ./nix.nix
    ./homebrew.nix
    ./openwhispr.nix
    ./nosleep.nix
    ./security.nix
  ];

  nixpkgs.hostPlatform = vars.system;

  system.primaryUser = vars.user;
  users.users.${vars.user}.home = vars.home;

  environment.systemPackages = (import ../packages.nix pkgs).common;
  fonts.packages = [ pkgs.nerd-fonts.jetbrains-mono ];

  environment.variables = {
    HOMEBREW_NO_ANALYTICS = "1";
    HOMEBREW_NO_ENV_HINTS = "1";
    HOMEBREW_NO_ASK = "1"; # no [y/n] before upgrades
    HOMEBREW_NO_AUTO_UPDATE = "1"; # `just rebuild` runs `brew update` once
    LIBRARY_PATH = "${pkgs.libiconv}/lib";
  };

  # config/zsh/.zshrc sets up the prompt and completion itself. Doing it here first cost 35 ms per shell, and this
  # compinit rebuilt the completion cache every time without the folders .zshrc adds.
  programs.zsh = {
    promptInit = "";
    enableGlobalCompInit = false;
    enableBashCompletion = false;
  };

  # Twingate only sees office names while it is the default resolver, and Tailscale
  # outranks it unless told not to. So Tailscale stays out of system DNS (see
  # modules/home/activation.nix) and answers only ts.net names, through this file.
  environment.etc."resolver/ts.net" = {
    text = "nameserver 100.100.100.100";
    # Accept the hand-created file from before this declaration, plus the one
    # tailscaled writes, so a switch replaces either instead of aborting.
    knownSha256Hashes = [
      "8ec2fad1fddce9b9fec9f558d3623ce783d1b630ba516f8e58672dda3edbc9eb"
      "2c28f4fe3b4a958cd86b120e7eb799eee6976daa35b228c885f0630c55ef626c"
    ];
  };

  # Reuse one connection per host for 10 minutes: agents start a new ssh for every command, and the
  # handshake took most of each call. A lost network is noticed after 30 s instead of hanging the
  # command. ~/.ssh/config is read first, so a host can opt out there with `ControlMaster no`.
  # Drop a stuck connection with `ssh -O exit <host>`.
  programs.ssh.extraConfig = ''
    Host *
      ControlMaster auto
      ControlPath ~/.ssh/cm-%C
      ControlPersist 10m
      ServerAliveInterval 10
      ServerAliveCountMax 3
  '';

  # Every file in /etc/resolver is treated as a domain, backups included.
  system.activationScripts.etc.text = lib.mkAfter ''
    rm -f /etc/resolver/ts.net.before-nix-darwin
  '';

  # Number of files the kernel keeps in its vnode cache. The default of 263k is too small for the
  # biggest checkouts, so scanning one again was as slow as the first time. Bigger is not free: every
  # 30 s launchd calls sync(), which visits each cached file. At 2M that took 1 s of CPU each time, and
  # the cache held about 1.9 GB of RAM that cannot be swapped. 512k fits nearly every checkout.
  # /etc/sysctl.conf is no longer read, hence a boot-time daemon. The cache does not shrink while
  # running: reboot after lowering this. Keep the check in jobs/agent-perf-check.sh in step.
  launchd.daemons.maxvnodes.serviceConfig = {
    ProgramArguments = [
      "/usr/sbin/sysctl"
      "kern.maxvnodes=524288"
    ];
    RunAtLoad = true;
  };

  # Don't rebuild the nix-darwin manual on every change.
  documentation.doc.enable = false;
  documentation.info.enable = false;

  system.configurationRevision = self.rev or self.dirtyRev or null;
  system.stateVersion = 6;
}

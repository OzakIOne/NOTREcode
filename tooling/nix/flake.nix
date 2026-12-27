{
  description = "The tools a NOTREcode checkout needs, at the versions the repository pins: Node, pnpm and jj";

  # One pinned revision that has the Node and jj versions below. Move it when they move.
  inputs.nixpkgs.url = "github:NixOS/nixpkgs/23bf3288d87fd6d46b0f2ef6e7050b770839f5d6";

  outputs =
    { nixpkgs, ... }:
    let
      inherit (nixpkgs) lib;

      # `node tooling/toolchain-pin/main.ts` (part of lint) holds these to .node-version, package.json and the jj floor.
      # Nix copies the folder of a flake into its store, so this one reads nothing outside its own folder.
      nodeVersion = "24.22.3";
      pnpmVersion = "12.23.0";
      jjVersion = "0.48.0";

      # nixpkgs is behind on pnpm, so this takes the program pnpm publishes on npm for each platform.
      # A new version needs new hashes: `npm view @pnpm/exe.<platform>@<version> dist.integrity`.
      pnpmBuilds = {
        x86_64-linux = {
          platform = "linux-x64";
          hash = "sha512-vu/N1nUJxLA0IIumbxL/rR6leGA+++SQY0XL+5KPJ1O2kyvzJoLQYL1ibLGO7TRqsZ90wclboEdhIIWvr3Qsig==";
        };
        aarch64-linux = {
          platform = "linux-arm64";
          hash = "sha512-RLby8T0CIWAbljrbmjaX6S3PYhMHnLbUp+IDcOmZIY1/+wy8hJoQpjMPZlV4VJIGl8lZKUXtxJcLJ2XZ1z2SVw==";
        };
        aarch64-darwin = {
          platform = "darwin-arm64";
          hash = "sha512-ny5+L92frsfyV3/B3zadYQuU5kBV8o2TXB5WnhBUoJ/9Mz32FVglMr8g1HmUc01yfKkjopZ4rmF1G7vs68JxIg==";
        };
      };

      from =
        package: version:
        lib.throwIfNot (package.version == version)
          "the pinned nixpkgs has ${package.pname} ${package.version}, flake.nix says ${version}: move the nixpkgs revision or the version in tooling/nix/flake.nix"
          package;

      pnpmFor =
        pkgs:
        let
          build = pnpmBuilds.${pkgs.stdenv.hostPlatform.system};
        in
        pkgs.stdenv.mkDerivation {
          pname = "pnpm";
          version = pnpmVersion;
          src = pkgs.fetchurl {
            url = "https://registry.npmjs.org/@pnpm/exe.${build.platform}/-/exe.${build.platform}-${pnpmVersion}.tgz";
            inherit (build) hash;
          };
          nativeBuildInputs = lib.optional pkgs.stdenv.hostPlatform.isLinux pkgs.autoPatchelfHook;
          buildInputs = lib.optional pkgs.stdenv.hostPlatform.isLinux pkgs.stdenv.cc.cc.lib;
          dontConfigure = true;
          dontBuild = true;
          dontStrip = true;
          installPhase = ''
            runHook preInstall
            install -Dm755 pnpm "$out/bin/pnpm"
            ln -s pnpm "$out/bin/pn"
            install -Dm644 LICENSE "$out/share/licenses/pnpm/LICENSE"
            runHook postInstall
          '';
          meta = {
            description = "Fast, disk space efficient package manager for JavaScript";
            homepage = "https://pnpm.io/";
            license = lib.licenses.mit;
            mainProgram = "pnpm";
            platforms = builtins.attrNames pnpmBuilds;
            sourceProvenance = [ lib.sourceTypes.binaryNativeCode ];
          };
        };
    in
    {
      devShells = lib.genAttrs (builtins.attrNames pnpmBuilds) (
        system:
        let
          pkgs = nixpkgs.legacyPackages.${system};
        in
        {
          default = pkgs.mkShellNoCC {
            packages = [
              (from pkgs.nodejs_24 nodeVersion)
              (pnpmFor pkgs)
              (from pkgs.jujutsu jjVersion)
            ];
          };
        }
      );
    };
}

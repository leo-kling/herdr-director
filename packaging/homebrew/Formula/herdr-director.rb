class HerdrDirector < Formula
  desc "Team of coding agents in Herdr, led by the one you talk to"
  homepage "https://leok.dev/director/docs/"
  url "https://github.com/leo-kling/herdr-director/releases/download/v0.0.0/herdr-director-0.0.0.tar.gz"
  sha256 "0000000000000000000000000000000000000000000000000000000000000000"
  license "MIT"

  # On macOS, Python and Git come with Apple's Command Line Tools, which Homebrew needs too.
  uses_from_macos "python"

  def install
    # What Director shows when a version is out. The archive has the line for mise.
    (buildpath/"PACKAGED").atomic_write "brew update && brew upgrade leo-kling/tap/herdr-director\n"
    # Not libexec: Homebrew moves CHANGELOG.md out of it, and Director reads that file.
    pkgshare.install Dir["*"] - ["bin"]
    # A link, not a copy: the command finds its files through it.
    bin.install_symlink pkgshare/"mods/director/bin/herdr-director"
  end

  def caveats
    <<~EOS
      Director runs in Herdr. If you do not have Herdr yet:
        brew install --cask herdr-app

      Then add Director to Herdr, now and after each upgrade:
        herdr-director setup

      Before you uninstall this formula:
        herdr-director uninstall
    EOS
  end

  test do
    ENV["HERDR_APP_HOME"] = testpath/"herdr"
    assert_match "Run: herdr-director setup", shell_output("#{bin}/herdr-director doctor", 1)
    assert_equal version.to_s, (pkgshare/"VERSION").read.strip
    assert_path_exists pkgshare/"CHANGELOG.md"
    refute_path_exists testpath/"herdr"
  end
end

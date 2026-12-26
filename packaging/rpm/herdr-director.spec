# Built by scripts/package, which makes the source archive and gives the version.
Name:           herdr-director
Version:        %{director_version}
Release:        1
Summary:        A team of coding agents in Herdr
License:        MIT
URL:            https://leok.dev/director/docs/
Source0:        %{name}-%{version}.tar.gz
BuildArch:      noarch
AutoReqProv:    no
Requires:       bash
Requires:       git >= 2.31
Requires:       python3 >= 3.9

%description
Director adds a team to Herdr, an app where you run coding agents. You talk to
one agent, the lead. It splits your request into tickets, gives each one to
another agent, then reviews and merges what comes back.

After the install, run: herdr-director setup
It installs Herdr if you do not have it, adds Director to it, and asks first.

%prep
%setup -q

%build

# No scriptlet: each user runs herdr-director setup, and nothing here touches a home folder.
%install
mkdir -p %{buildroot}%{_datadir}/%{name} %{buildroot}%{_bindir}
cp -a . %{buildroot}%{_datadir}/%{name}/
ln -s ../share/%{name}/mods/director/bin/%{name} %{buildroot}%{_bindir}/%{name}

%files
%{_datadir}/%{name}
%{_bindir}/%{name}

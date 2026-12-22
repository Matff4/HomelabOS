# vPro-KVM

**Status — planned.** Web-only plugin. Evaluate MeshCentral first. Neither backend has been verified on the target hardware. This specification covers two MINISFORUM MS-01 SE nodes. The proposed marketplace ID is `vpro-kvm` to satisfy the lowercase manifest rules. The display name and public path retain `vPro-KVM`.

## Operator experience

Open **`https://<homelabos-ip>/plugins/vPro-KVM/`** from a management workstation. Sign in, choose either physical node, and use its keyboard, video and mouse from the browser. The console must work during POST, in UEFI setup, in the bootloader and after an OS failure. Both consoles must be usable simultaneously in separate tabs. A reachable PVE API is never a prerequisite.

The first release targets a desktop browser. Install with a backend and `components: []`. The plugin must add no widget, app icon, action or launcher to the LCD. Setup, login and console selection live entirely on the management website. PVE guest consoles, shell access, provisioning new firmware, virtual media, power actions and rack-wide PDU commands are outside this release.

## Assumptions to verify before development

[MINISFORUM lists the Intel I226-LM](https://store.minisforum.com/products/minisforum-ms-01-se-workstation?variant=48870695076085) as the vPro-capable interface. Confirm the actual hardware and cabling on each machine. A vPro label alone does not establish that headless KVM works.

| Check | Node A | Node B |
| --- | --- | --- |
| Exact CPU, board revision, BIOS and management firmware | Pending | Pending |
| I226-LM wired to management network, stable AMT address, trusted TLS identity | Pending | Pending |
| AMT provisioned, KVM redirection available and enabled | Pending | Pending |
| Control mode, local consent workflow and unattended eligibility | Pending | Pending |
| Video and keyboard at POST/UEFI with no monitor attached | Pending | Pending |
| Video, pointer alignment and keyboard after OS handoff | Pending | Pending |

Record results separately without publishing addresses, serial numbers or credentials. Test using the actual headless rack configuration. If video is blank, investigate the graphics path and display detection before selecting a backend.

[Intel documents mandatory local consent in Client Control Mode](https://www.intel.com/content/www/us/en/support/articles/000038266/technologies/intel-active-management-technology-intel-amt.html). Respect firmware policy. Show a consent prompt, timeout and cancellation when required. Report attended-only access explicitly. Unattended recovery requires a separate successful test on each node under its approved policy. If the hardware lacks KVM or cannot meet the recovery requirement, assess an external IP KVM for that node. Changing the web frontend cannot add missing firmware capabilities.

## Proposed architecture

```text
Management browser
    │ HTTPS / WSS
    ▼
HomelabOS HTTPS entry point on the Pi
    │ authenticated console session
    ▼
Isolated KVM service on independent infrastructure
    ├── Intel AMT on node A
    └── Intel AMT on node B
```

The KVM service may run on the Pi under a separate account if measurements show sufficient capacity, or on another independently powered management machine. The Pi and management switch must remain reachable. Check whether switching, routing, DNS, authentication or certificate validation depend on a VM hosted on either target. Document a tested local recovery path for those dependencies. A live console is impossible during loss of power to the entire rack.

Keep the Go monitoring agent read-only. No host SSH keys, new guest agents or console commands over the telemetry channel. The KVM service owns authentication, AMT connections and session policy. The marketplace plugin registers the web entry and reports service health. The gateway owns its web setup page. Disabling the plugin must remove access and terminate sessions.

### Implementation sequence

| Milestone | Work | Evidence to proceed |
| --- | --- | --- |
| 1. Host readiness | Complete the two-node matrix above. Confirm how the operator reaches the independent management network if PVE is down. | Two separately identified AMT endpoints, their trust chains, consent requirements and a recovery path. Keep secrets outside the ticket. |
| 2. Backend trial | Run an isolated MeshCentral instance on independent management infrastructure. Add only the two approved AMT targets. Test one console, then two. | Record results for POST, UEFI, OS handoff, both tabs, consent and disconnects. Compare idle and dual-console resource use against the kiosk baseline. |
| 3. Web-only integration | Use a backend-only plugin and an independently supervised gateway. Define install, upgrade, disable and removal behavior. Configure the HTTPS prefix and WebSocket routing. | Compare the component list and dashboard layout before and after install. Both must remain unchanged. No console traffic goes through the Go collector. |
| 4. Operator trial | Test setup, login, node grants, reconnect, revocation and recovery during a scheduled window. | Complete the acceptance checklist on each host and publish the runbook before enabling regular access. |

If independent infrastructure is unavailable, measure the Pi first. Reject that placement if it disrupts cooling, metering, dashboard responsiveness or simultaneous sessions. A failed trial must leave the existing dashboard and monitoring services usable.

### Backend decision

1. **Evaluate [MeshCentral](https://github.com/Ylianst/MeshCentral) first.** Demonstrate agentless AMT KVM, per-node access controls, login and MFA, headless boot, consent handling, concurrent tabs and reconnects. Test the exact URL prefix, redirects, cookies, static assets and WebSocket upgrades behind the gateway. Record versions, supported integration interfaces, memory, CPU and update procedure.
2. **Consider a dedicated gateway** if a required behavior fails. Document the specific gap and prototype only that part using maintained AMT and browser console libraries. Estimate dependency maintenance, security updates, licensing and operational burden before choosing.
3. Record the decision with evidence for both nodes. Neither option may depend on a VM running on a target host for recovery.

### Web and security requirements

- Serve the exact case-sensitive path above, redirect the missing trailing slash, and use a certificate trusted by management clients with the actual IP or DNS name in its SAN. Keep access on the management LAN or VPN. Never expose raw AMT interfaces to the browser or public internet.
- Existing `/apps/{id}/...` static assets and `/api/plugins/{id}/...` HTTP dispatch do not provide the required HTTPS and WebSocket gateway. Design a dedicated route with upgrade support, bounded sessions and timeouts. Avoid publishing the existing unauthenticated dashboard API through that route.
- URL paths do not isolate browser origins. Reserve the console origin for trusted code. If other plugin scripts would share it, keep the requested URL as the entry point and redirect to a dedicated management origin before login. Review this trade-off before implementation.
- Allow first-run setup only through an administrator-authorized bootstrap. Disable open registration. Require named users, MFA, login throttling, explicit per-node grants and separate setup and console permissions. Document admin recovery when the cluster is offline.
- Validate origin and authorization on every WebSocket upgrade. Bind each session to one authenticated user and one configured node. Recheck permissions during sessions and close on logout, revocation or expiry. Protect state-changing HTTP requests against CSRF. Use secure, HttpOnly, SameSite cookies. Follow the [OWASP WebSocket guidance](https://cheatsheetseries.owasp.org/cheatsheets/WebSocket_Security_Cheat_Sheet.html).
- Store AMT credentials only in the isolated service's protected secret store. Use separate credentials per node, validate each node's TLS identity, and require explicit approval for identity changes. Keep secrets out of URLs, frontend storage, plugin JSON, ordinary backups and logs.
- Audit login attempts, configuration changes and session start/end with user, node, timestamp and outcome. Never record video, keystrokes, passwords or consent codes. Restrict audit access and define retention before rollout.

## Required screens

| Screen | Behavior |
| --- | --- |
| Login | Sign in, complete MFA, sign out, see session expiry and recover access through an authorized local procedure. |
| Setup | Configure two named targets, management addresses, trust and credential references. Test each independently. Show separate results for connectivity, TLS, authentication, KVM and consent. Prevent arbitrary session destinations. |
| Nodes | Show only authorized targets, each with a distinct name, last check, availability, consent requirement and connection action. Distinguish an unavailable controller from a powered-down host. |
| Console | Keep the target name visible. Support fit-to-window, native resolution, fullscreen, keyboard capture and release, function keys, Ctrl+Alt+Del, pointer input, reconnect and explicit disconnect. Release pressed keys on focus loss. Warn before taking over another user's session. |

## Acceptance and rollout

- [ ] Complete the hardware matrix. Record any attended-only limitations before committing to unattended recovery.
- [ ] During an approved maintenance window, demonstrate pre-boot access to each node and recovery with both hypervisors unavailable. Verify that the operator can reach login and both management interfaces without cluster services.
- [ ] Run both consoles for 30 minutes. Confirm independent input, correct node labels, usable pointer alignment and uninterrupted fan control, power metering and kiosk operation. Record latency, dropped sessions, Pi CPU and memory.
- [ ] Verify login and setup through the public prefix. Reject anonymous access, unauthorized node switches, untrusted certificates, cross-origin sockets and expired sessions. Confirm logout and revocation interrupt active consoles.
- [ ] Disconnect one target and restore it. The other console must continue. Reconnection must preserve target identity, clear stuck keys and respect consent requirements.
- [ ] Test restart, upgrade, backup and rollback. Confirm the service can be disabled without breaking the dashboard and audit records contain no secrets.
- [ ] Publish the selected design, operator setup, recovery runbook and known limitations with the plugin release.

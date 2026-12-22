# vPro-KVM

**Status — [web-only pilot 0.1.0](VPRO_PILOT.md).** The MeshCentral service and HTTPS gateway have been deployed. Physical host acceptance remains open. This specification covers two MINISFORUM MS-01 SE nodes. The proposed marketplace ID is `vpro-kvm` to satisfy the lowercase manifest rules. The display name and public path retain `vPro-KVM`.

## Backend research and recommendation

Trial **MeshCentral in LAN mode** on the Pi with one Intel AMT-only group per host. Use its native login and console for the first hardware test. Keep management available when both PVE machines are down. Enrollment, headless testing and concurrent operation still need hardware verification.

| Candidate | Evidence | Decision |
| --- | --- | --- |
| [MeshCentral](https://docs.meshcentral.com/intelamt/) | The AMT-only group and Add Local workflow can reach pre-provisioned LAN devices without installing a Mesh Agent. [The server implements local AMT enrollment](https://github.com/Ylianst/MeshCentral/blob/master/meshuser.js). | First choice for a trial. Verify that console-only users can be denied power, provisioning and unrelated functions. |
| [Device Management Toolkit Console](https://github.com/device-management-toolkit/console#readme) | Direct AMT connectivity with a Go service and web UI. The upstream README labels its downloadable tags alpha and advises against production use. | Lab reference. Recheck release status before adopting it. |
| Dedicated Go service with [DMT React KVM controls](https://github.com/device-management-toolkit/ui-toolkit-react) | A purpose-built two-node view. The React controls cover presentation. We would own AMT session integration, authorization, audit, upgrades and recovery. | Fallback if a measured constraint justifies the maintenance cost. First prove an end-to-end video and input session with a maintained redirection implementation. |
| [Management Presence Server](https://github.com/device-management-toolkit/mps) with CIRA | Device-initiated tunnels for remote networks. | Defer while the Pi can directly reach both controllers. |

### Setup checklist for each MS-01 SE

1. Identify the **I226-LM** jack. [MINISFORUM's SE specification](https://global.minisforum.com/products/minisforum-ms-01-se-workstation) assigns vPro to the LM. The I226-V is the other jack. No verified physical left/right mapping is assumed. From the host shell, use `lspci -D | grep -i I226`, then `ls /sys/bus/pci/devices/<full-LM-PCI-address>/net`. If supported, `ethtool -p <interface> 10` blinks the identification LED. Otherwise match the permanent MAC to the switch port. Avoid disconnecting a live cluster link.
2. Check the firmware for AMT provisioning, network access, KVM and redirection listener support. Record the control mode and consent policy. [Intel's KVM guide](https://software.intel.com/sites/manageability/AMT_Implementation_and_Reference_Guide/WordDocuments/enablingkvm.htm) describes the redirection transport. Enabling ME alone does not demonstrate KVM.
3. Give each controller a stable reachable management identity. Verify its TLS certificate or approved pin separately. [Intel's port list](https://software.intel.com/sites/manageability/AMT_Implementation_and_Reference_Guide/WordDocuments/manageabilityports.htm) identifies TCP 16993 for HTTPS management and 16995 for TLS redirection. Restrict the gateway's AMT connections to these two targets. Avoid plaintext fallback and direct browser access to AMT. The Pi's development VNC ports serve a different purpose.
4. Verify [user consent](https://software.intel.com/sites/manageability/AMT_Implementation_and_Reference_Guide/WordDocuments/userconsent1.htm) with a person present. Test first with a monitor, then in the installed headless configuration. If only the first test works, isolate display detection before changing the backend. Record which stages have usable video and input.

### Pilot deployment

- Run an isolated, version-pinned service under a dedicated account on the Pi, outside the FastAPI worker. Confirm arm64 dependency availability before enabling it. An independent management box is the fallback if the Pi cannot sustain both streams.
- Reserve a dedicated HTTPS origin for the console. The pilot reserves the Pi’s HTTPS origin for KVM and uses the requested path as a landing page with a fixed link to the native login. This avoids rewriting backend cookies, asset paths and WebSocket URLs. Use the same path throughout only if tested with a supported upstream prefix configuration. Keep a locally resolvable name and trust chain usable during cluster outages.
- A separately installed administrator-managed gateway should own TLS, service lifecycle and a fixed upstream. The plugin may expose health and installation state. It must never accept a user-supplied proxy destination, write privileged proxy configuration or launch arbitrary services. Block direct backend access. Disable the route and close active sockets on removal. Test this before release.
- Use supported interfaces. Avoid copying login cookies, automating web forms or depending on undocumented internal WebSocket messages. Start with the native console after sign-in. A bespoke two-host page can follow if the selected backend supports it.
- Treat certificate identity checks on both management and redirection, session termination, MFA, host isolation and restricted operator privileges as acceptance gates. Verify on the selected release.
- Compare idle, one-console and two-console measurements under the same workload. Include process RSS, CPU, first-frame delay, input delay, reconnects, PDU sampling gaps and fan faults. Reject any design that disrupts the kiosk or depends on a target VM during recovery.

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
    │ fixed redirect to isolated console origin, then login over HTTPS / WSS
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

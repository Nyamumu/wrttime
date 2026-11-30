// 무선으로 인터넷 연결 (클라이언트 모드, 무선 설정 화면 아래 카드)
//   무선 장치 하나로 다른 무선 네트워크(카페, 호텔, 다른 공유기)에 접속하고, 그 연결을 인터넷(WAN)으로 쓴다.
//   - network: 'wwan' 인터페이스 (DHCP, metric 20 = 유선 인터넷이 함께 연결되어 있으면 유선을 먼저 쓴다)
//   - firewall: 'wwan'을 인터넷(wan) 영역에 넣는다 (NAT와 들어오는 연결 차단이 유선 인터넷과 같게)
//   - wireless: mode 'sta'인 wifi-iface (이 화면이 만들면 이름은 wrttime_sta)
//   같은 무선 장치의 AP는 접속한 무선의 채널을 따라간다. 끄면 sta만 disabled 1로 두고 나머지 설정은 남긴다.

const WWAN = 'wwan';
const STA_SECTION = 'wrttime_sta';
const STA_SECURITY = [
  ['psk2', 'WPA2-PSK'],
  ['sae-mixed', 'WPA2/WPA3 혼합'],
  ['sae', 'WPA3-SAE'],
  ['psk', 'WPA-PSK (오래된 공유기)'],
  ['none', '암호 없음'],
];

// iwinfo scan 결과의 암호화 -> 보안 방식 값. 기업용(802.1X)은 지원하지 않으므로 null.
function scanSecurity(enc) {
  if (!enc || !enc.enabled) return 'none';
  const auth = enc.authentication || [];
  const wpa = enc.wpa || [];
  if (auth.includes('802.1x')) return null;
  if (auth.includes('sae')) return auth.includes('psk') ? 'sae-mixed' : 'sae';
  if (auth.includes('psk')) return wpa.some((v) => v >= 2) ? 'psk2' : 'psk';
  if (auth.includes('owe')) return null;
  return 'psk2';
}

function scanBand(r) {
  const ch = +r.channel;
  return r.band ? String(r.band) : ch <= 14 ? '2g' : '5g';
}

// opts: { radios, ifaces, status, reload, isAlive }
function wifiClientCard({ radios, ifaces, status, reload, isAlive }) {
  const body = h('div', null, h('span', { class: 'muted' }, '불러오는 중...'));
  const pill = h('span', { class: 'pill off' }, '꺼짐');
  const el = h('section', { class: 'card form-card' },
    h('div', { class: 'card-head' }, h('h3', null, '무선으로 인터넷 연결 (클라이언트 모드)'), pill),
    h('p', { class: 'muted' }, '유선 인터넷 대신 다른 무선 네트워크(카페, 호텔, 다른 공유기 등)에 접속해서 인터넷으로 씁니다. 이 공유기에 연결한 기기는 그대로 이 공유기를 통해 인터넷을 씁니다.'),
    body);

  const sta = ifaces.find((i) => i.mode === 'sta' && asList(i.network).includes(WWAN))
    || ifaces.find((i) => i['.name'] === STA_SECTION) || null;
  const usable = radios.filter((r) => ['2g', '5g', '6g'].includes(radioBand(r)));
  const staIfname = sta && Object.values(status || {}).flatMap((r) => r.interfaces || [])
    .filter((i) => i.section === sta['.name']).map((i) => i.ifname).find(Boolean);
  // 검색에 쓸 무선 장치 이름 (그 대역의 실행 중인 아무 인터페이스)
  const scanIfname = (radio) => ((status[radio] || {}).interfaces || []).map((i) => i.ifname).find(Boolean);

  (async () => {
    let net, fw, dump, info;
    try {
      [net, fw, dump, info] = await Promise.all([
        uciSections('network'),
        uciSections('firewall'),
        ubus('network.interface', 'dump').catch(() => ({ interface: [] })),
        staIfname ? ubus('iwinfo', 'info', { device: staIfname }).catch(() => null) : null,
      ]);
    } catch (e) {
      const text = await loadFailureText(e);
      if (isAlive() && text) body.replaceChildren(h('p', { class: 'msg' }, text));
      return;
    }
    if (isAlive()) draw(net || [], fw || [], dump.interface || [], info);
  })();

  function draw(net, fw, ifs, info) {
    const on = sta && sta.disabled !== '1';
    const wwan = ifs.find((i) => i.interface === WWAN);
    const lan = ifs.find((i) => i.interface === 'lan');
    const addr = wwan && (wwan['ipv4-address'] || [])[0];
    const lanAddr = lan && (lan['ipv4-address'] || [])[0];
    const gw = wwan && ((wwan.route || []).find((r) => r.target === '0.0.0.0') || {}).nexthop;
    const linked = !!(info && info.ssid && info.bssid && info.bssid !== '00:00:00:00:00:00');
    if (on) {
      const [cls, text] = addr ? ['ok', '연결됨'] : linked ? ['warn', '주소 받는 중'] : ['warn', '연결 중'];
      pill.className = 'pill ' + cls;
      pill.textContent = text;
    }
    // 위쪽 공유기와 내부 주소 대역이 겹치면 인터넷이 안 된다
    const clash = addr && lanAddr && sameSubnet(addr.address, lanAddr.address, prefixToMask(Math.min(addr.mask, lanAddr.mask)));

    const toggle = toggleEl(on, '무선으로 인터넷 연결 사용');
    const radioOpts = usable.map((r) => [r['.name'], BAND_LABEL[radioBand(r)] + (usable.filter((x) => radioBand(x) === radioBand(r)).length > 1 ? ` (${r['.name']})` : '')]);
    const defRadio = (sta && sta.device) || (usable.find((r) => radioBand(r) === '5g') || usable[0] || {})['.name'] || '';
    const radioSel = selectEl(radioOpts, defRadio);
    const ssid = h('input', { type: 'text', value: (sta && sta.ssid) || '', spellcheck: 'false', autocomplete: 'off' });
    const enc = selectEl(STA_SECURITY, ((sta && sta.encryption) || 'psk2').split('+')[0]);
    const key = h('input', { type: 'password', value: (sta && sta.key) || '', autocomplete: 'new-password', spellcheck: 'false' });
    const showKey = toggleEl(false, '암호 보기');
    showKey.input.addEventListener('change', () => { key.type = showKey.input.checked ? 'text' : 'password'; });
    const fRadio = formField('사용할 대역', radioSel, '이 대역의 무선 채널은 접속한 무선의 채널을 따라 바뀝니다');
    const fSsid = formField('접속할 무선 이름 (SSID)', ssid);
    const fEnc = formField('보안 방식', enc);
    const fKey = formField('무선 암호', key, '8~63자');
    const keyBox = h('div', null, fKey.el, showKey.el);
    enc.addEventListener('change', () => { keyBox.hidden = enc.value === 'none'; });
    keyBox.hidden = enc.value === 'none';

    // 주변 무선 검색
    const scanBtn = h('button', { class: 'btn btn-ghost btn-small', type: 'button' }, '주변 무선 검색');
    const scanBox = h('div', { class: 'scan-box' });
    scanBtn.addEventListener('click', async () => {
      const dev = scanIfname(radioSel.value);
      if (!dev) { scanBox.replaceChildren(h('p', { class: 'msg warn-msg' }, '이 대역의 무선이 꺼져 있어 검색할 수 없습니다. 위에서 무선을 켜고 적용한 뒤 다시 검색하거나, 이름을 직접 입력해 주세요.')); return; }
      scanBtn.disabled = true;
      scanBox.replaceChildren(h('span', { class: 'muted' }, '검색하는 중입니다... (10초쯤 걸립니다)'));
      let list;
      try {
        list = ((await ubus('iwinfo', 'scan', { device: dev }, state.sid, 30000)).results || []);
      } catch (e) {
        scanBtn.disabled = false;
        if (await handleDenied(e) === 'expired') return;
        scanBox.replaceChildren(h('p', { class: 'msg' }, '검색하지 못했습니다. 잠시 뒤 다시 시도하거나 이름을 직접 입력해 주세요.'));
        return;
      }
      scanBtn.disabled = false;
      if (!isAlive()) return;
      // 같은 이름은 신호가 가장 센 것 하나만, 숨긴 무선은 뺀다
      const best = new Map();
      for (const r of list) {
        if (!r.ssid) continue;
        const k = r.ssid + '|' + scanBand(r);
        if (!best.has(k) || (r.signal || -200) > (best.get(k).signal || -200)) best.set(k, r);
      }
      const rows = [...best.values()].sort((a, b) => (b.signal || -200) - (a.signal || -200));
      if (!rows.length) { scanBox.replaceChildren(h('p', { class: 'muted' }, '주변에서 무선 네트워크를 찾지 못했습니다.')); return; }
      scanBox.replaceChildren(h('div', { class: 'table-wrap' }, h('table', null,
        h('thead', null, h('tr', null, ...['이름', '신호', ''].map((x) => h('th', null, x)))),
        h('tbody', null, rows.map((r) => {
          const sec = scanSecurity(r.encryption);
          const pick = h('button', { class: 'btn btn-ghost btn-small', type: 'button', disabled: sec === null }, sec === null ? '지원 안 함' : '선택');
          pick.addEventListener('click', () => {
            ssid.value = r.ssid;
            enc.value = sec;
            keyBox.hidden = sec === 'none';
            fSsid.setError(null);
            scanBox.replaceChildren();
            (sec === 'none' ? ssid : key).focus();
          });
          // 휴대폰에서도 버튼이 보이게 채널/보안은 이름 아래 한 줄로
          const secText = sec === null ? '기업용 (802.1X)' : (STA_SECURITY.find(([k]) => k === sec) || [sec, sec])[1];
          return h('tr', null,
            h('td', null, h('b', null, r.ssid),
              h('div', { class: 'muted' }, `${r.channel}번 · ${BAND_LABEL[scanBand(r)] || ''} · ${secText}`)),
            h('td', { class: 'nowrap', title: `${r.signal} dBm` }, wifiBars(r.signal), h('span', { class: 'dbm' }, ` ${r.signal} dBm`)),
            h('td', { class: 'nowrap' }, pick));
        })))));
    });

    const fields = h('div', null,
      h('div', { class: 'fieldset' }, fRadio.el),
      h('div', { class: 'actions', style: 'justify-content:flex-start;margin-top:0' }, scanBtn),
      scanBox,
      h('div', { class: 'fieldset' }, fSsid.el, fEnc.el), keyBox);
    const sync = () => { fields.hidden = !toggle.input.checked; };
    toggle.input.addEventListener('change', sync);
    sync();

    const applyBtn = h('button', { class: 'btn btn-inline', type: 'button' }, '적용');
    applyBtn.addEventListener('click', async () => {
      [fSsid, fKey].forEach((f) => f.setError(null));
      const want = toggle.input.checked;
      const ops = [];
      if (want) {
        let bad = false;
        if (!ssid.value.trim() || utf8Len(ssid.value) > 32) { fSsid.setError('1~32바이트로 입력해 주세요.'); bad = true; }
        if (enc.value !== 'none' && !/^[\x20-\x7e]{8,63}$/.test(key.value)) { fKey.setError('영문/숫자/기호 8~63자로 입력해 주세요.'); bad = true; }
        if (bad) return;
        const radio = usable.find((r) => r['.name'] === radioSel.value);
        if (!net.some((s) => s['.type'] === 'interface' && s['.name'] === WWAN)) {
          ops.push({ op: 'add', config: 'network', type: 'interface', name: WWAN, values: { proto: 'dhcp', metric: '20' } });
        }
        const zone = fw.find((s) => s['.type'] === 'zone' && s.name === 'wan')
          || fw.find((s) => s['.type'] === 'zone' && asList(s.network).includes('wan'));
        if (zone && !asList(zone.network).includes(WWAN)) {
          ops.push({ op: 'set', config: 'firewall', section: zone['.name'], values: { network: [...asList(zone.network), WWAN] } });
        }
        if (radio && radio.disabled === '1') ops.push({ op: 'set', config: 'wireless', section: radio['.name'], values: { disabled: '' } });
        const values = { device: radioSel.value, mode: 'sta', network: WWAN, ssid: ssid.value, encryption: enc.value,
          key: enc.value === 'none' ? '' : key.value, disabled: '' };
        ops.push(sta
          ? { op: 'set', config: 'wireless', section: sta['.name'], values }
          : { op: 'add', config: 'wireless', type: 'wifi-iface', name: STA_SECTION, values });
      } else if (sta && sta.disabled !== '1') {
        ops.push({ op: 'set', config: 'wireless', section: sta['.name'], values: { disabled: '1' } });
      }
      if (!ops.length) { infoModal('설정 적용', '바뀐 내용이 없습니다.'); return; }
      const ok = await confirmDialog('무선으로 인터넷 연결', [
        want ? `'${ssid.value}'에 접속해서 인터넷으로 씁니다. 이 대역의 무선은 잠시 끊기고, 접속한 무선의 채널로 바뀝니다.`
          : '무선으로 인터넷 연결을 끕니다.',
        h('p', { class: 'msg warn-msg' }, `${WIFI_APPLY_TIMEOUT}초 안에 이 공유기와 다시 연결되지 않으면 이전 설정으로 자동으로 되돌아갑니다.`),
      ], '적용');
      if (!ok) return;
      applyBtn.disabled = true;
      const r = await runApply(ops, { timeout: WIFI_APPLY_TIMEOUT });
      applyBtn.disabled = false;
      if (isAlive() && (r === 'applied' || r === 'rolledback')) reload();
    });

    const stateRows = on ? kv([
      ['접속한 무선', linked ? info.ssid : '접속하지 못함'],
      ['신호', linked && info.signal ? `${info.signal} dBm` : '-'],
      ['받은 주소', addr ? `${addr.address}/${addr.mask}` : '-'],
      ['게이트웨이', gw || '-'],
    ]) : null;
    body.replaceChildren(...[
      stateRows,
      on && !linked ? h('p', { class: 'msg warn-msg' }, '무선에 접속하지 못했습니다. 이름과 암호를 확인하고, 공유기를 접속할 무선에 더 가깝게 두세요.') : null,
      clash ? h('p', { class: 'msg' }, `받은 주소(${addr.address})가 이 공유기의 내부 네트워크(${lanAddr.address})와 같은 대역이라 인터넷이 되지 않습니다. `,
        h('a', { href: '#/lan' }, '내부 네트워크 설정'), '에서 주소를 다른 대역(예: 192.168.10.1)으로 바꿔 주세요.') : null,
      toggle.el, fields,
      h('p', { class: 'muted' }, '유선 인터넷이 함께 연결되어 있으면 유선을 먼저 씁니다.'),
      h('div', { class: 'actions' }, applyBtn),
    ].filter(Boolean));
  }

  return el;
}

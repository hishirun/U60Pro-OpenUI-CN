#!/bin/sh
# Read-only Dual-SIM & hardware identity CGI; authenticates via agent bearer token.
# Never performs modem NV/EFS writes, AT mutations, or airplane-mode changes.
set -eu
if [ "${REQUEST_METHOD:-GET}" != "GET" ]; then
    printf 'Status: 405 Method Not Allowed\r\nContent-Type: application/json\r\nCache-Control: no-store\r\n\r\n{"ok":false,"error":"Method Not Allowed"}\n'
    exit 0
fi
if [ -z "${HTTP_AUTHORIZATION:-}" ] || ! /usr/bin/curl --fail --silent --connect-timeout 2 --max-time 5 -H "Authorization: $HTTP_AUTHORIZATION" http://192.168.0.1:9090/api/device >/dev/null 2>&1; then
    printf 'Status: 401 Unauthorized\r\nContent-Type: application/json\r\nCache-Control: no-store\r\n\r\n{"ok":false,"error":"Unauthorized"}\n'
    exit 0
fi
exec /usr/bin/ucode -e '
import * as ubus from "ubus";

function clean_str(v) {
    if (type(v) != "string") return "";
    return trim(v);
}

let conn = ubus.connect();
if (!conn) {
    printf("Status: 503 Service Unavailable\r\nContent-Type: application/json\r\nCache-Control: no-store\r\n\r\n%.J\n", {
        ok: false,
        error: "无法连接系统 ubus 服务"
    });
    exit(0);
}

let im1 = conn.call("zwrt_zte_mdm.api", "get_imei", {}) || {};
let im2 = conn.call("zwrt_zte_mdm.api", "get_imei2", {}) || {};
let sim = conn.call("zwrt_zte_mdm.api", "get_sim_info", {}) || {};
let cur = conn.call("zwrt_zte_mdm.api", "zte_get_current_slot_info", {}) || {};
let com = conn.call("zwrt_zte_mdm.api", "get_zwrt_common_info", {}) || {};
let msn = conn.call("zwrt_zte_mdm.api", "get_modem_msn", {}) || {};
let net = conn.call("zte_nwinfo_api", "nwinfo_get_netinfo", {}) || {};
conn.disconnect();

let active_slot = clean_str(sim.current_sim_slot);
if (active_slot != "1" && active_slot != "2") {
    let cur0 = clean_str(cur.current_sim_slot);
    if (cur0 == "0") active_slot = "1";
    else if (cur0 == "1") active_slot = "2";
}

let data = {
    read_only: true,
    support_dual_sim: (clean_str(sim.support_dual_sim) == "1"),
    active_slot: active_slot ? int(active_slot) : null,
    active_slot_raw: clean_str(cur.current_sim_slot),
    active_imei: clean_str(cur.imei) || clean_str(im1.imei),
    imei1: clean_str(im1.imei),
    imei2: clean_str(im2.imei2),
    imei_sv: clean_str(com.imei_sv),
    modem_main_state: clean_str(sim.modem_main_state),
    switch_card_status: clean_str(sim.switch_card_status),
    device: {
        manufacturer: clean_str(com.manufacturer),
        market_name: clean_str(com.device_market_name) || clean_str(com.device_alias_name),
        model: clean_str(com.model_name),
        hardware_version: clean_str(com.hardware_version),
        inner_version: clean_str(com.wa_inner_version),
        integrate_version: clean_str(com.integrate_version),
        build_date: clean_str(com.build_date),
        modem_msn: clean_str(msn.modem_msn),
        wlan_mac: clean_str(sim.wlan_mac_address),
    },
    network: {
        provider: clean_str(net.network_provider_fullname) || clean_str(net.network_provider),
        roam: clean_str(net.simcard_roam),
        select_mode: clean_str(net.net_select_mode),
    },
    slots: [
        {
            slot: 1,
            active: (active_slot == "1"),
            provisioned: (clean_str(sim.sim1_provision_state) == "1"),
            state: clean_str(sim.sim_states),
            operator: clean_str(sim.Operator),
            spn_hex: clean_str(sim.spn_name_data),
            mcc: clean_str(sim.mdm_mcc),
            mnc: clean_str(sim.mdm_mnc),
            iccid: clean_str(sim.sim_iccid) || (active_slot == "1" ? clean_str(cur.iccid) : ""),
            imsi: clean_str(sim.sim_imsi),
            msisdn: clean_str(sim.msisdn),
            pin_status: clean_str(sim.pin_status),
            pin_retries: clean_str(sim.pinnumber),
            puk_retries: clean_str(sim.puknumber),
            carrier_type: clean_str(sim.seecom_card_carrier_type),
        },
        {
            slot: 2,
            active: (active_slot == "2"),
            provisioned: (clean_str(sim.sim2_provision_state) == "1"),
            state: clean_str(sim.sim2_states),
            operator: clean_str(sim.Operator2),
            spn_hex: "",
            mcc: clean_str(sim.sim2_mdm_mcc),
            mnc: clean_str(sim.sim2_mdm_mnc),
            iccid: clean_str(sim.sim2_iccid) || (active_slot == "2" ? clean_str(cur.iccid) : ""),
            imsi: clean_str(sim.sim2_imsi),
            msisdn: "",
            pin_status: clean_str(sim.sim2_pin_status),
            pin_retries: clean_str(sim.sim2_pinnumber),
            puk_retries: clean_str(sim.sim2_puknumber),
            carrier_type: "",
        }
    ]
};

printf("Content-Type: application/json\r\nCache-Control: no-store\r\n\r\n%.J\n", {
    ok: true,
    data
});
'

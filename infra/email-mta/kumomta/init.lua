local kumo = require 'kumo'

local M = {}

kumo.on('init', function()
  -- Configure durable spool directories on fast NVMe/SSD storage
  kumo.define_spool {
    name = 'data',
    path = '/var/spool/kumomta/data',
    kind = 'RocksDB',
  }

  kumo.define_spool {
    name = 'meta',
    path = '/var/spool/kumomta/meta',
    kind = 'RocksDB',
  }

  -- Configure local bounce/FBL webhook delivery log
  kumo.configure_log_hook {
    name = 'webhook_logger',
    per_record = {
      Delivery = { enable = true },
      Bounce = { enable = true },
      TransientFailure = { enable = true },
      Feedback = { enable = true },
      Rejection = { enable = true },
    },
  }

  -- SMTP listener for inbound bounces and ARF complaint feedback loops
  kumo.start_esmtp_listener {
    listen = '0.0.0.0:25',
    hostname = os.getenv('MTA_HOSTNAME') or 'mail1.auth.example.com',
    banner = 'OTP Mail ESMTP Ready',
    relay_hosts = { '127.0.0.1', '::1' },
  }

  -- Authenticated HTTP injection listener (internal Docker network only)
  kumo.start_http_listener {
    listen = '0.0.0.0:8000',
    trusted_hosts = { '127.0.0.1', '::1', '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16' },
  }
end)

kumo.on('get_egress_pool', function(pool_name)
  local dedicated_ip = os.getenv('MTA_DEDICATED_IP') or '0.0.0.0'
  local helo_host = os.getenv('MTA_HOSTNAME') or 'mail1.auth.example.com'

  if pool_name == 'otp-transactional' then
    kumo.define_egress_source {
      name = 'dedicated_v4_1',
      source_address = dedicated_ip,
      ehlo_domain = helo_host,
    }
    return kumo.make_egress_pool {
      name = 'otp-transactional',
      entries = {
        { name = 'dedicated_v4_1', weight = 1 },
      },
    }
  end
end)

kumo.on('get_egress_path_config', function(domain, source_name, site_name)
  return kumo.make_egress_path {
    connection_limit = 200,
    max_deliveries_per_connection = 500,
    max_message_rate = '10000/min',
    enable_tls = 'Opportunistic',
    prohibited_hosts = { '127.0.0.0/8', '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16' },
    refresh_strategy = 'Ttl',
  }
end)

kumo.on('http_message_generated', function(msg)
  local dkim_domain = msg:get_meta('dkim_domain')
  local dkim_selector = msg:get_meta('dkim_selector') or 's1'
  local egress_pool = msg:get_meta('egress_pool') or 'otp-transactional'

  msg:set_meta('queue', egress_pool .. ':' .. (dkim_domain or 'default'))

  if dkim_domain then
    local key_path = string.format('/opt/kumomta/etc/dkim/%s/%s.key', dkim_domain, dkim_selector)
    local signer = kumo.dkim.rsa_sha256_signer {
      domain = dkim_domain,
      selector = dkim_selector,
      headers = { 'From', 'To', 'Subject', 'Date', 'Message-ID', 'Feedback-ID' },
      key = key_path,
    }
    msg:dkim_sign(signer)
  end
end)

return M

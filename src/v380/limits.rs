pub const DEFAULT_PORT: u16 = 8800;
pub const DISCOVERY_PORT: u16 = 10008;
pub const DISCOVERY_LOCAL_PORT: u16 = 10009;
pub const ONVIF_DISCOVERY_PORT: u16 = 3702;
pub const ONVIF_DISCOVERY_GROUP: [u8; 4] = [239, 255, 255, 250];

pub const CONNECT_TIMEOUT_MS: u32 = 5000;
pub const RESPONSE_TIMEOUT_MS: u32 = 5000;
pub const STREAM_LOGIN_IDLE_MS: f64 = 500.0;
pub const DEFAULT_STALL_TIMEOUT_MS: u32 = 15000;
pub const MIN_STALL_TIMEOUT_MS: u32 = 1000;
pub const MAX_STALL_TIMEOUT_MS: u32 = 120_000;

pub const MAX_USERNAME_LEN: usize = 32;
pub const MAX_PASSWORD_LEN: usize = 48;

pub const AUTH_REQUEST_LEN: usize = 520;
pub const AUTH_RESPONSE_LEN: usize = 256;
pub const STREAM_REQUEST_LEN: usize = 256;
pub const STREAM_RESPONSE_LEN: usize = 412;
pub const STREAM_RESPONSE_MIN_LEN: usize = 8;

pub const FRAGMENT_HEADER_LEN: usize = 12;
pub const MAX_FRAGMENT_PAYLOAD: usize = 20_000;
pub const INNER_HEADER_LEN: usize = 16;
pub const START_CODE_WINDOW: usize = 16;
pub const READ_CHUNK: usize = 16 * 1024;
pub const MAX_RESYNC_BYTES: usize = 64 * 1024;

pub const MAX_VIDEO_FRAME: usize = 1 << 20;
pub const MAX_AUDIO_FRAME: usize = 64 * 1024;

pub const MAX_QUEUED_MEDIA_BYTES: usize = 4 << 20;
pub const MAX_QUEUED_MEDIA_ITEMS: usize = 256;

pub const MAX_V380_DATAGRAM: usize = 1024;
pub const MAX_ONVIF_DATAGRAM: usize = 16 * 1024;
pub const MAX_ONVIF_MATCHES: usize = 8;
pub const MAX_XML_DEPTH: usize = 24;
pub const MAX_IDENTITY_LEN: usize = 128;
pub const MAX_XADDR_LEN: usize = 200;
pub const MAX_LABEL_LEN: usize = 64;
pub const MAX_CANDIDATES: usize = 64;

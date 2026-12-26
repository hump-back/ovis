/** Words of a failure that name its cause plainly, read by the web app (userError.ts). */
export const DISK_FULL = /\bENOSPC\b|disk full|no space left/i;
export const NO_PERMISSION = /\bEACCES\b|\bEPERM\b|permission denied/i;

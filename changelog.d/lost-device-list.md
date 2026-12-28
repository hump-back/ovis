### Fixed
- A PC that has paired devices before and lost its device list (`devices.json`) no longer takes itself for a new one. It
  used to open to its network and make paired phones forget it. It now stays closed, says what happened in Settings → PCs &
  devices, and starts a new list only when you pair a device again at the PC itself or add the PC to your account.
- A device that could not be removed because the disk took no write can now be removed with a second try. It stays locked
  out and listed until then. Before, the second try found no such device, and no device could connect until Ovis restarted.

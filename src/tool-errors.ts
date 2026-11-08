export const CHANNEL_PARAM =
  'Adapter instance to send through, e.g. "p2p:orca". Omit only inside a turn started by a channel message; any other turn must name channel and target explicitly.'

export const READ_CHANNEL_PARAM =
  'Adapter instance to read through, e.g. "onebot:main". Omit only inside a turn started by a channel message; any other turn must name channel and target explicitly.'

export const TARGET_PARAM =
  'Address on that channel, as the channel names it. Omit only together with channel inside a turn started by a channel message.'

export const NO_TURN =
  'This turn was not started by a channel message, so this tool is unavailable here. End the turn without calling it.'

export const P2P_IMPRESSION =
  'This is a peer-to-peer turn with no impression partition. Do not read or write impressions here.'

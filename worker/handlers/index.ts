import type { HandlerMap } from '../lib/router';
import { handlers as accounts } from './accounts';
import { handlers as articles } from './articles';
import { handlers as auth } from './auth';
import { handlers as cast } from './cast';
import { handlers as control } from './control';
import { handlers as devices } from './devices';
import { handlers as music } from './music';
import { handlers as playlists } from './playlists';
import { handlers as preselections } from './preselections';
import { handlers as security } from './security';
import { handlers as standby } from './standby';
import { handlers as styles } from './styles';
import { handlers as system } from './system';

/** 74 个契约端点全部在此注册；buildRoutes 会在缺项时直接抛错。 */
export const handlers: HandlerMap = {
  ...system,
  ...auth,
  ...accounts,
  ...devices,
  ...styles,
  ...preselections,
  ...music,
  ...control,
  ...articles,
  ...cast,
  ...standby,
  ...playlists,
  ...security,
};

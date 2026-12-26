import { ChevronDown, CircleHelp } from 'lucide-react';
import { DEFAULT_SCREEN_ASSETS } from './default-screens';
import { DEVICE_NAMES, type DeviceType } from './types';
import './screen-guidance.css';

export type ScreenGuideTarget = 'primary' | 'secondary' | 'cover';
export interface ScreenGuidanceData {
  title: string;
  target: ScreenGuideTarget;
  width: number;
  height: number;
  sourceAsset: string;
  sourceWidth: number;
  sourceHeight: number;
  alternate?: { width: number; height: number };
  preparation: string;
  framing: string;
}

// Dimensions of the built-in demos. These are recommended aspect ratios.
const examples = {
  iphone: { width: 1206, height: 2622, sourceAsset: DEFAULT_SCREEN_ASSETS.iphone },
  duo: { width: 1600, height: 1125, sourceAsset: DEFAULT_SCREEN_ASSETS['duo-wallpaper'] },
  cover: { width: 774, height: 1125, sourceAsset: DEFAULT_SCREEN_ASSETS['duo-cover-wallpaper'] },
  ipad: { width: 2064, height: 2752, sourceAsset: DEFAULT_SCREEN_ASSETS.ipad },
  mac: { width: 1146, height: 746, sourceAsset: DEFAULT_SCREEN_ASSETS.mac },
  watch: { width: 375, height: 407, sourceAsset: DEFAULT_SCREEN_ASSETS.watch },
} as const;

export function getScreenGuidance(
  device: DeviceType,
  target: ScreenGuideTarget = 'primary',
): ScreenGuidanceData {
  const activeTarget = device === 'duo' ? target : 'primary';
  const example = device === 'duo' && activeTarget === 'cover' ? examples.cover : examples[device];
  const base = {
    target: activeTarget,
    width: example.width,
    height: example.height,
    sourceAsset: example.sourceAsset,
    sourceWidth: example.width,
    sourceHeight: example.height,
  };
  if (device === 'duo') {
    if (activeTarget === 'cover')
      return {
        ...base,
        title: 'Cover display',
        preparation:
          'Use a portrait design for the outside display. Include any status bar and home indicator you want in the shot.',
        framing:
          'Keep important content away from the camera and rounded corners. Your inside design stays separate.',
      };
    if (activeTarget === 'secondary')
      return {
        ...base,
        width: example.width / 2,
        title: 'Second inner half',
        preparation:
          'Use a separate portrait design for this half. Its crop and fit controls are independent of the first half.',
        framing:
          'This example is half the full inside canvas. The cover display has its own design.',
      };
    return {
      ...base,
      title: 'Inside display',
      preparation:
        'Use one complete landscape design across both halves. Include any system UI you want in the shot.',
      framing:
        'Keep important content clear of the fold, camera area and rounded corners. With Separate inner halves, prepare each design at 800 × 1125 or larger in the same proportion.',
    };
  }
  if (device === 'ipad')
    return {
      ...base,
      title: DEVICE_NAMES.ipad,
      alternate: { width: example.height, height: example.width },
      preparation:
        'Portrait and landscape screenshots both work. The tablet turns to follow your uploaded image.',
      framing:
        'Include any status bar and Dock you want to show. Keep important content clear of the rounded corners.',
    };
  if (device === 'mac')
    return {
      ...base,
      title: DEVICE_NAMES.mac,
      preparation:
        'Use a landscape screenshot of the display, without another laptop frame. Include the menu bar and Dock if you want them in the shot.',
      framing: 'Keep important content clear of the display corners and camera area.',
    };
  if (device === 'watch')
    return {
      ...base,
      title: DEVICE_NAMES.watch,
      preparation:
        'Use a straight-on screenshot of the watch display, without a case or band around it.',
      framing: 'Keep the full face in your image. The curved display masks its outer edges.',
    };
  return {
    ...base,
    title: DEVICE_NAMES.iphone,
    preparation:
      'Use a portrait screenshot of the display, without another phone frame. Include any status bar and home indicator you want to show.',
    framing: 'Keep important content clear of the camera area and rounded corners.',
  };
}

export function ScreenGuidance({
  device,
  target = 'primary',
}: {
  device: DeviceType;
  target?: ScreenGuideTarget;
}) {
  const guide = getScreenGuidance(device, target);
  return (
    <details className="screen-guidance">
      <summary>
        <span className="screen-guidance-label">
          <CircleHelp size={14} aria-hidden="true" />
          Screen guide
        </span>
        <span className="screen-guidance-size">
          <small>Example canvas</small>
          <span>
            {guide.width} × {guide.height}
          </span>
        </span>
        <ChevronDown className="screen-guidance-chevron" size={13} aria-hidden="true" />
      </summary>
      <div className="screen-guidance-body">
        <p className="screen-guidance-title">{guide.title}</p>
        {guide.alternate && (
          <p className="screen-guidance-alternate">
            Landscape example: {guide.alternate.width} × {guide.alternate.height}
          </p>
        )}
        <p>{guide.preparation}</p>
        <p>{guide.framing}</p>
        <p>
          <strong>Fill screen</strong> crops extra edges. <strong>Fit inside</strong> keeps the
          whole image and may leave space.
        </p>
        <p className="screen-guidance-note">
          Example image dimensions are shown, not a required export size. Larger screenshots work
          too; exporting larger does not add source detail.
        </p>
      </div>
    </details>
  );
}

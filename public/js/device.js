// What kind of device this is, for the zip sheet and the help: the steps after a zip download
// differ per phone.

// Phones and tablets: a finger, not a mouse (same test as the folder view's isPhone).
export const isTouchDevice = () => matchMedia('(pointer: coarse)').matches;

export function platform() {
  const ua = navigator.userAgent;
  if (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return 'ios';
  if (/Android/.test(ua)) return 'android';
  return 'other';
}

// What to do once the zip is on the phone.
export function zipSteps(os = platform()) {
  if (os === 'ios') {
    return {
      title: 'On iPhone, after downloading:',
      steps: [
        'Open the Files app and go to Downloads.',
        'Tap the zip file. A folder with the same name appears next to it.',
        'Open that folder, tap ⋯ (top right) → Select, then Select All. Tap Share and choose Save Images.',
      ],
    };
  }
  if (os === 'android') {
    return {
      title: 'On Android, after downloading:',
      steps: [
        'Tap the download notification, or open the Files app and go to Downloads.',
        'Tap the zip file and choose Extract.',
        'Open the new folder to see your photos. They also show up in your gallery app.',
      ],
    };
  }
  return { title: 'After downloading:', steps: ['Open the zip file to unpack it. Your photos are in the folder that appears.'] };
}

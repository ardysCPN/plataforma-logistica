module.exports = {
  Platform: {
    OS: 'web',
    select: (objs) => objs.web || objs.default,
  },
  AppState: {
    currentState: 'active',
    addEventListener: () => ({ remove: () => {} }),
  },
  Vibration: {
    vibrate: () => {},
  },
};

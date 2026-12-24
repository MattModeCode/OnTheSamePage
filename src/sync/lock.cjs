'use strict';

// One task at a time, in the order asked. A task that fails does not stop the ones queued behind it.
// The Brightspace full crawl and the 15-minute deadlines pass share one, so they never crawl or sign in together.
function createLock() {
  let tail = Promise.resolve();
  return {
    run(task) {
      const result = tail.then(task);
      tail = result.catch(() => {});
      return result;
    },
  };
}

module.exports = { createLock };

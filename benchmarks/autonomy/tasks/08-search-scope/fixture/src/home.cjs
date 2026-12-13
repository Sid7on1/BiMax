const { matches } = require('./search.cjs');

exports.suggestions = (items, input) => matches(items, input);

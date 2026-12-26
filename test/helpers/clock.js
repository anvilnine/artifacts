// Loaded into a server with --import. Each SIGUSR2 puts its clocks five minutes ahead.
import { performance } from 'node:perf_hooks';

let ahead = 0;
process.on('SIGUSR2', () => { ahead += 5 * 60 * 1000; });
const [steady, wall] = [performance.now.bind(performance), Date.now];
performance.now = () => steady() + ahead;
Date.now = () => wall() + ahead;

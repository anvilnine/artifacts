// The names `artifacts connect` gives a computer. The server takes no other name, because the page
// shows it beside the code: "your macbook" or "official support" would help somebody who sent the code.
import { randomInt } from 'node:crypto';

const FIRST = 'amber bold brisk calm clear cosy crisp dapper eager early fair fond gentle glad golden happy humble keen kind lively lucky mellow merry neat noble plucky quick quiet ready rosy silver steady sunny swift tidy warm wise witty'.split(' ');
const SECOND = 'badger beaver bison crane curlew deer dove falcon ferret finch fox gecko hare heron ibis jay koala lark lemur lynx marten mole moose newt otter owl panda puffin quail rabbit raven robin seal sparrow stork swan tapir wren'.split(' ');

export const randomComputerName = () => `${FIRST[randomInt(FIRST.length)]} ${SECOND[randomInt(SECOND.length)]}`;

export function isComputerName(text) {
  const [first, second, ...more] = typeof text === 'string' ? text.split(' ') : [];
  return FIRST.includes(first) && SECOND.includes(second) && !more.length;
}

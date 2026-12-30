// 글을 올리는 곳. 계정마다 X와 Threads 가운데 한 곳이나 두 곳에 연결한다. 글은 한 번만 쓰고, 연결한 곳마다 따로 올린다.

/**
 * read는 글 하나(posts의 한 줄)가 그곳에 어디까지 올라갔는지, write는 그것을 적을 칸들이다.
 * main과 reply는 올라간 글과 댓글의 번호, key는 보내는 중이라는 표시(pipeline.js의 send), link는 글을 볼 수 있는 주소
 */
export const CHANNELS = {
  x: {
    name: 'X',
    read: (post) => ({ main: post.main_id, reply: post.reply_id, key: post.send_key }),
    write: ({ main, reply, key }) => ({ main_id: main, reply_id: reply, send_key: key }),
  },
  threads: {
    name: 'Threads',
    read: ({ threads }) => ({ main: null, reply: null, key: null, link: null, ...(threads && JSON.parse(threads)) }),
    write: (sent) => ({ threads: Object.values(sent).some(Boolean) ? JSON.stringify(sent) : null }),
  },
};

/** 이 계정을 연결해 둔 곳 */
export const channelsOf = (account) => Object.keys(CHANNELS).filter((id) => account[id]);
/** 한 곳에만 올라간 글은 쓴 날에만 다른 곳에 마저 올린다. 날이 바뀌었거나 그사이 바로잡은 글은 적힌 말이 이미 틀렸다. */
export const isFresh = (post, today) => post.written === today && post.fixes === '[]';
/** 글이 올라간 곳 */
export const sentTo = (post) => Object.keys(CHANNELS).filter((id) => CHANNELS[id].read(post).main);

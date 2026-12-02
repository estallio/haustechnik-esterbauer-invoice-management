import React, { useCallback } from 'react';

import { useDispatch, useSelector } from 'react-redux';

import { TextField } from '@fluentui/react/lib/TextField';

const Title = ({ id, select, update, className }) => {
  const dispatch = useDispatch();

  const title = useSelector((state) => select(state, id).title);

  const titleChanged = useCallback(
    (e, value) => {
      dispatch(update({ id, changes: { title: value } }));
    },
    [dispatch],
  );

  return (
    <TextField value={title} className={className} onChange={titleChanged} />
  );
};

export default React.memo(Title);

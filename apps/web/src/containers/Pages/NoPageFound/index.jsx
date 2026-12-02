import { useLocation, useNavigate } from 'react-router';

import NoPageFound from '../../../features/NoPageFound';

const Page = () => {
  const navigate = useNavigate();
  const location = useLocation();

  return (
    <NoPageFound
      currentAddress={location.pathname + location.search}
      navigateTo={navigate}
    />
  );
};

export default Page;

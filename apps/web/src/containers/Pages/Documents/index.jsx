import { useNavigate } from 'react-router';

import Documents from '../../../features/Documents/view/PivotContainer';

const Page = () => {
  const navigate = useNavigate();
  return <Documents navigateTo={navigate} />;
};

export default Page;
